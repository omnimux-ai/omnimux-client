import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Badge, Button, IconButton, IconCloseOutline16, InputField, createPortalSafe } from 'dsh-ui-kit/controls'
import {
  IconAgentPresetOutlineRegular, IconChecklistOutlineRegular, IconChevronUpOutlineRegular,
  IconLayersOutlineRegular, IconPaperPlaneOutlineRegular, IconStopFillRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import {
  WORKER_DOCK_CLOSE_DELAY,
  WORKER_DOCK_OPEN_DELAY,
  compareWorkerDockItems,
  computeCenteredDockPopoverPosition,
  computeScrollFadeState,
  nextWorkerDockListIndex,
  workerDockItemGlyph,
  workerDockPillGlyph,
} from './worker-dock-helpers.js'
import { ApprovalRejectEditor } from './AttentionInbox.jsx'
import { FirstRunBootCard, shouldShowFirstRunBoot } from './FirstRunBootCard.jsx'
import { containsNode, focusFirstFocusable, isImeComposing, trapDialogFocus } from './a11y-helpers.js'
import { TaskReportModal, errorKey } from './commands.jsx'
import {
  approvalsForChat,
  askStateLabelKey,
  cancelCauseLabelKey,
  dedupWorksForTasks,
  isActiveTask,
  ownSession,
  pauseReasonLabelKey,
  pausedWorksForBot,
  resolveApprovalReason,
  stoppedWorksForBot,
  tasksForChat,
  worksForBot,
} from './store.js'

export { askStateLabelKey, cancelCauseLabelKey, pauseReasonLabelKey }

const EMPTY_SUB = () => () => {}

function useResolvedSnapshot(useBots, botsClient) {
  const subscribed = useSyncExternalStore(
    botsClient?.subscribe ?? EMPTY_SUB,
    botsClient?.getSnapshot ?? (() => undefined),
  )
  return typeof useBots === 'function' ? useBots(s => s) : subscribed
}

function useResolvedStatus(useSessionStatus, sessionId, session) {
  const statuses = typeof useSessionStatus === 'function' ? useSessionStatus(s => s) : undefined
  const fromStore = statuses?.get?.(sessionId)
  if (fromStore) return fromStore
  if (session && (!session.id || session.id === sessionId)) return session
  return undefined
}

export function originLabelKey(origin) {
  if (origin === 'bot-handoff') return 'originBotHandoff'
  if (origin === 'fg-handoff') return 'originFgHandoff'
  if (origin === 'api') return 'originApi'
  return 'originTask'
}

export function workStatusLabelKey(status) {
  if (status === 'queued') return 'workStatusQueued'
  if (status === 'waiting') return 'workStatusWaiting'
  if (status === 'paused') return 'workStatusPaused'
  if (status === 'needs_verification') return 'workStatusNeedsVerification'
  if (status === 'stopped') return 'stopped'
  return 'workStatusRunning'
}

export function formatWorkerModelLabel(model, effort) {
  const raw = String(model ?? '').trim()
  if (!raw) return ''
  let label = raw
  if (!raw.startsWith('local-')) {
    const slash = raw.indexOf('/')
    if (slash > 0 && slash < raw.length - 1) label = raw.slice(slash + 1)
  }
  const cleanEffort = String(effort ?? '').trim()
  return cleanEffort ? `${label} ${cleanEffort}` : label
}

export function WorkerLiveMeta({ t, item, inline = false }) {
  if (!item?.model && !item?.liveTool?.name) return null
  const modelLabel = item.model ? formatWorkerModelLabel(item.model, item.effort) : ''
  const fullModelTitle = [item.model, item.effort].filter(Boolean).join(' ')
  const Tag = inline ? 'span' : 'div'
  return <Tag className="omx-worker-live-meta">
    {item.model && (
      <span className="omx-worker-model-badge" title={fullModelTitle || modelLabel}>
        <Badge size="sm" variant="neutral">{modelLabel}</Badge>
      </span>
    )}
    {item.liveTool?.name && <span className="omx-worker-live-tool" title={t('workerLiveTool', { tool: item.liveTool.name })}>{t('workerLiveTool', { tool: item.liveTool.name })}</span>}
  </Tag>
}

function WorkerDockGlyph({ glyph, chip = false }) {
  if (glyph === 'running' && chip) {
    return <span className="omx-worker-dock-dot-grid" aria-hidden="true">
      <span /><span /><span />
      <span /><span /><span />
      <span /><span /><span />
    </span>
  }
  return <span className="omx-worker-dock-glyph" aria-hidden="true">
    <span className="omx-worker-dock-dot" data-glyph={glyph} />
  </span>
}

export function PausedWorkHeading({ workRef, from, to }) {
  const participants = [from, to].filter(Boolean).join(' → ')
  if (!workRef && !participants) return null
  return <div className="omx-task-meta">
    {workRef && <Badge size="sm" variant="warning">{`#${workRef}`}</Badge>}
    {participants && <span className="omx-task-name">{participants}</span>}
  </div>
}

export function taskStatusBadgeVariant(status) {
  if (status === 'done') return 'success'
  if (status === 'failed') return 'error'
  if (status === 'waiting_approval') return 'warning'
  if (status === 'running') return 'brand'
  return 'default'
}

export function taskStatusLabelKey(status) {
  if (status === 'waiting_approval') return 'waitingApproval'
  if (status === 'waiting_work') return 'waiting'
  if (status === 'done' || status === 'failed' || status === 'stopped' || status === 'running') return status
  return 'waiting'
}

const SEND_MODES = [
  { value: 'queue', key: 'sendModeQueue' },
  { value: 'steer', key: 'sendModeSteer' },
  { value: 'interrupt', key: 'sendModeInterrupt' },
]

function computePopoverPosition(triggerEl) {
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800
  const width = Math.min(392, Math.max(260, vw - 16))
  const rect = triggerEl?.getBoundingClientRect?.() ?? { top: 40, bottom: 40, right: width + 16, left: 16 }
  const anchorRight = rect.right > 0 ? rect.right : width + 16
  const left = Math.max(8, Math.min(anchorRight - width, vw - width - 8))
  const rawTop = (rect.bottom > 0 ? rect.bottom : 40) + 6
  const top = Math.max(8, Math.min(rawTop, Math.max(8, vh - 220)))
  return { top, left, width }
}

function computeDockPopoverPosition(triggerEl, popoverEl) {
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800
  const rect = triggerEl?.getBoundingClientRect?.() ?? {}
  const measured = popoverEl?.offsetHeight > 0 ? popoverEl.offsetHeight : 0
  return computeCenteredDockPopoverPosition(rect, measured, { width: vw, height: vh })
}

function isHoverCapablePointer(event) {
  const type = event?.pointerType
  return !type || type === 'mouse' || type === 'pen'
}

function TaskFollowUpRow({ t, taskId, draft, mode, readOnly, busyKey, onDraftChange, onModeChange, onSend }) {
  const sendBusy = busyKey === `send:${taskId}`
  return <>
    <div className="omx-send-modes" role="group" aria-label={t('sendFollowUp')}>
      {SEND_MODES.map(item => {
        const activeMode = mode === item.value
        return <Button
          key={item.value}
          size="xs"
          variant={activeMode ? 'secondary' : 'ghost'}
          className="omx-send-mode-chip"
          data-omx-send-mode={item.value}
          aria-pressed={activeMode}
          disabled={readOnly || sendBusy}
          onClick={() => onModeChange(item.value)}
        >
          {t(item.key)}
        </Button>
      })}
    </div>
    <div className="omx-task-send-row">
      <div className="omx-task-send-input">
        <InputField
          aria-label={t('followUpPlaceholder')}
          placeholder={t('followUpPlaceholder')}
          value={draft}
          disabled={readOnly || sendBusy}
          onChange={event => onDraftChange(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !isImeComposing(event)) {
              event.preventDefault()
              if (!readOnly && !sendBusy && busyKey === undefined && draft.trim()) {
                onSend()
              }
            }
          }}
        />
      </div>
      <Button
        size="xs"
        variant="primary"
        leadingIcon={<IconPaperPlaneOutlineRegular size={12} />}
        disabled={readOnly || !draft.trim() || busyKey !== undefined}
        loading={sendBusy}
        onClick={onSend}
      >
        {mode === 'interrupt' ? t('interruptAndSend') : t('sendFollowUp')}
      </Button>
    </div>
  </>
}

export function formatRelativeAge(ts, t, now = Date.now()) {
  if (!Number.isFinite(ts) || ts <= 0) return ''
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000))
  if (diffSec < 60) return t('workerAgeJustNow')
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return t('workerAgeMinutes', { count: diffMin })
  return t('workerAgeHours', { count: Math.floor(diffMin / 60) })
}

function useGestureHold(items, getId, active = true, scopeKey = '') {
  const [holding, setHolding] = useState(false)
  const flagsRef = useRef({ hover: false, pointer: false, focus: false })
  const heldOrderRef = useRef([])
  const heldMapRef = useRef(new Map())

  useEffect(() => {
    if (!active) {
      flagsRef.current = { hover: false, pointer: false, focus: false }
      setHolding(false)
    }
  }, [active])

  useEffect(() => {
    flagsRef.current = { hover: false, pointer: false, focus: false }
    heldOrderRef.current = []
    heldMapRef.current = new Map()
    setHolding(false)
  }, [scopeKey])

  const updateHolding = () => {
    const next = flagsRef.current.hover || flagsRef.current.pointer || flagsRef.current.focus
    setHolding(next)
  }

  let orderedItems = items
  if (holding && heldOrderRef.current.length > 0) {
    const liveMap = new Map(items.map(item => [getId(item), item]))
    const merged = []
    const seen = new Set()
    for (const id of heldOrderRef.current) {
      const live = liveMap.get(id)
      const fallback = heldMapRef.current.get(id)
      if (live) {
        merged.push(live)
        seen.add(id)
      } else if (fallback) {
        merged.push(fallback)
        seen.add(id)
      }
    }
    for (const item of items) {
      const id = getId(item)
      if (!seen.has(id)) {
        merged.push(item)
        seen.add(id)
      }
    }
    orderedItems = merged
  } else {
    heldOrderRef.current = items.map(getId)
    heldMapRef.current = new Map(items.map(item => [getId(item), item]))
  }

  const bind = {
    onMouseEnter: () => { flagsRef.current.hover = true; updateHolding() },
    onMouseLeave: () => { flagsRef.current.hover = false; flagsRef.current.pointer = false; updateHolding() },
    onPointerDown: () => { flagsRef.current.pointer = true; updateHolding() },
    onPointerUp: () => { flagsRef.current.pointer = false; updateHolding() },
    onPointerCancel: () => { flagsRef.current.pointer = false; updateHolding() },
    onFocusCapture: () => { flagsRef.current.focus = true; updateHolding() },
    onBlurCapture: event => {
      if (!containsNode(event.currentTarget, event.relatedTarget)) {
        flagsRef.current.focus = false
        updateHolding()
      }
    },
  }

  const releaseId = id => {
    heldOrderRef.current = heldOrderRef.current.filter(itemId => itemId !== id)
    heldMapRef.current.delete(id)
  }

  return { holding, items: orderedItems, bind, releaseId }
}

export function TaskHeaderBar({ t, sessionId, session, useBots, useSessionStatus, hooks, botsClient: botsClientProp, openSession }) {
  const botsClient = botsClientProp ?? hooks?.bots
  const snapshot = useResolvedSnapshot(useBots, botsClient)
  const nativeStatus = useResolvedStatus(useSessionStatus, sessionId, session)
  const bots = snapshot?.bots ?? []
  const match = ownSession(bots, sessionId)
  const botId = match?.bot?.id
  const scopeKey = `${sessionId ?? ''}:${botId ?? ''}`

  const [lastScopeKey, setLastScopeKey] = useState(scopeKey)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [popoverPos, setPopoverPos] = useState({ top: 48, left: 16, width: 360 })
  const [draftByTask, setDraftByTask] = useState({})
  const [modeByTask, setModeByTask] = useState({})
  const [busyKey, setBusyKey] = useState()
  const [actionError, setActionError] = useState()
  const [reportTask, setReportTask] = useState()
  const [rejectingId, setRejectingId] = useState(null)

  const triggerRef = useRef(null)
  const popoverRef = useRef(null)
  const rejectTriggerRefs = useRef(new Map())
  const mountedRef = useRef(true)
  const scopeKeyRef = useRef(scopeKey)
  const scopeVersionRef = useRef(0)
  const inFlightRef = useRef(null)

  if (scopeKeyRef.current !== scopeKey) {
    scopeKeyRef.current = scopeKey
    scopeVersionRef.current += 1
    inFlightRef.current = null
  }

  if (lastScopeKey !== scopeKey) {
    setLastScopeKey(scopeKey)
    setPopoverOpen(false)
    setDraftByTask({})
    setModeByTask({})
    setBusyKey(undefined)
    setActionError(undefined)
    setReportTask(undefined)
    setRejectingId(null)
  }

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    if (!popoverOpen) return undefined
    focusFirstFocusable(popoverRef.current)
    return undefined
  }, [popoverOpen])

  useEffect(() => {
    if (!popoverOpen) {
      setRejectingId(null)
      return
    }
    const updatePos = () => setPopoverPos(computePopoverPosition(triggerRef.current))
    updatePos()
    const onKeyDown = event => {
      if (reportTask) return
      if (event.key === 'Tab') {
        trapDialogFocus(popoverRef.current, event)
        return
      }
      if (event.key !== 'Escape' || isImeComposing(event)) return
      event.preventDefault()
      event.stopPropagation()
      if (rejectingId !== null) {
        const prevId = rejectingId
        setRejectingId(null)
        rejectTriggerRefs.current.get(prevId)?.focus?.()
        return
      }
      setPopoverOpen(false)
      triggerRef.current?.focus?.()
    }
    const onPointerDown = event => {
      if (reportTask) return
      const target = event.target
      if (containsNode(popoverRef.current, target) || containsNode(triggerRef.current, target)) return
      setPopoverOpen(false)
    }
    window.addEventListener('resize', updatePos)
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('resize', updatePos)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [popoverOpen, reportTask, rejectingId])

  if (!match || !snapshot) return null

  const tasks = tasksForChat(snapshot, sessionId)
  const activeTasks = tasks.filter(isActiveTask)
  const works = dedupWorksForTasks(worksForBot(snapshot, match.bot.id, match.task), tasks)
  const stoppedWorks = stoppedWorksForBot(snapshot, match.bot.id, match.task)
  const paused = pausedWorksForBot(snapshot, match.bot.id, match.task)
  const approvals = approvalsForChat(snapshot, sessionId, match.bot.id, match.task)
  const isForegroundRunning = Boolean(match.current && !match.task && nativeStatus?.running)
  const isBackgroundTask = Boolean(match.task)
  const readOnly = snapshot.readOnly === true
  const urgentCount = approvals.length + paused.length
  const activeCount = activeTasks.length + works.length
  const hasSummaryItems = tasks.length > 0 || works.length > 0 || stoppedWorks.length > 0 || urgentCount > 0

  if (!hasSummaryItems && !isForegroundRunning && !isBackgroundTask) return null

  const botNameById = new Map(bots.map(b => [b.id, b.name]))
  const activeLang = typeof document !== 'undefined' ? document.documentElement?.lang : ''

  async function runGuarded(key, fn) {
    if (inFlightRef.current !== null || busyKey !== undefined) return
    const callScopeKey = scopeKeyRef.current
    const callVersion = scopeVersionRef.current
    const callToken = {}
    inFlightRef.current = callToken
    setBusyKey(key)
    setActionError(undefined)
    try {
      return await fn()
    } catch (cause) {
      console.debug?.('omnimux-bots: task UI action failed', cause?.code ?? cause?.message ?? cause)
      if (mountedRef.current && scopeKeyRef.current === callScopeKey && scopeVersionRef.current === callVersion) {
        setActionError(cause?.code ?? 'internal')
      }
      return undefined
    } finally {
      if (inFlightRef.current === callToken) inFlightRef.current = null
      if (mountedRef.current && scopeKeyRef.current === callScopeKey && scopeVersionRef.current === callVersion) {
        setBusyKey(undefined)
      }
    }
  }

  async function handleFgHandoff() {
    if (!botsClient?.fgHandoff || readOnly) return
    const callScopeKey = scopeKeyRef.current
    const callVersion = scopeVersionRef.current
    const result = await runGuarded('fg-handoff', () => botsClient.fgHandoff({
      botId: match.bot.id,
      expectedSessionId: sessionId,
    }))
    if (
      result?.sessionId
      && mountedRef.current
      && scopeKeyRef.current === callScopeKey
      && scopeVersionRef.current === callVersion
    ) {
      setPopoverOpen(false)
      openSession?.(result.sessionId)
    }
  }

  async function handleSendTask(task) {
    if (!botsClient?.sendTask || readOnly) return
    const draft = String(draftByTask[task.id] ?? '')
    const text = draft.trim()
    if (!text) return
    if (inFlightRef.current !== null || busyKey !== undefined) return
    const callScopeKey = scopeKeyRef.current
    const callVersion = scopeVersionRef.current
    const callToken = {}
    inFlightRef.current = callToken
    setBusyKey(`send:${task.id}`)
    setActionError(undefined)
    setDraftByTask(prev => ({ ...prev, [task.id]: '' }))
    const mode = modeByTask[task.id] ?? 'steer'
    try {
      await botsClient.sendTask(task.id, { text, steer: mode !== 'queue', mode })
    } catch (cause) {
      console.debug?.('omnimux-bots: task UI action failed', cause?.code ?? cause?.message ?? cause)
      if (mountedRef.current && scopeKeyRef.current === callScopeKey && scopeVersionRef.current === callVersion) {
        setDraftByTask(prev => ({ ...prev, [task.id]: draft }))
        setActionError(cause?.code ?? 'internal')
      }
    } finally {
      if (inFlightRef.current === callToken) inFlightRef.current = null
      if (mountedRef.current && scopeKeyRef.current === callScopeKey && scopeVersionRef.current === callVersion) {
        setBusyKey(undefined)
      }
    }
  }

  const pillLabel = urgentCount > 0
    ? t('taskPillUrgent', { count: urgentCount })
    : t('taskPillActive', { count: activeCount || tasks.length })

  const popoverStyle = {
    '--omnimux-bots-popover-top': `${popoverPos.top}px`,
    '--omnimux-bots-popover-left': `${popoverPos.left}px`,
    '--omnimux-bots-popover-width': `${popoverPos.width}px`,
  }

  return <div className="omx-task-header-actions">
    {isBackgroundTask && <Badge size="sm" variant="neutral" className="omx-bg-task-badge">{t('backgroundTaskBadge')}</Badge>}
    {isBackgroundTask && match.bot.sessionId && match.bot.sessionId !== sessionId && openSession && <Button
      size="xs"
      variant="ghost"
      className="omx-return-main-btn"
      onClick={() => openSession(match.bot.sessionId)}
    >
      {t('returnToMainChat')}
    </Button>}

    {isForegroundRunning && <Button
      size="xs"
      variant="outline"
      leadingIcon={<IconLayersOutlineRegular size={13} />}
      disabled={readOnly || busyKey !== undefined}
      loading={busyKey === 'fg-handoff'}
      onClick={handleFgHandoff}
    >
      {t('moveToBackground')}
    </Button>}

    {hasSummaryItems && <Button
      ref={triggerRef}
      size="xs"
      variant={urgentCount > 0 ? 'secondary' : 'ghost'}
      className="omx-task-pill"
      leadingIcon={<IconChecklistOutlineRegular size={13} />}
      aria-expanded={popoverOpen}
      aria-haspopup="dialog"
      onClick={() => {
        if (!popoverOpen) setPopoverPos(computePopoverPosition(triggerRef.current))
        setPopoverOpen(prev => !prev)
      }}
    >
      <span>{pillLabel}</span>
    </Button>}

    {popoverOpen && createPortalSafe(
      <div
        ref={popoverRef}
        className="omx-task-popover"
        role="dialog"
        aria-label={t('taskOverviewTitle')}
        style={popoverStyle}
      >
        <div className="omx-task-popover-head">
          <div className="omx-task-meta">
            <span className="omx-task-popover-title">{t('taskOverviewTitle')}</span>
            {readOnly && <Badge size="sm" variant="neutral">{t('readonly')}</Badge>}
          </div>
          <IconButton
            size="sm"
            variant="ghost"
            aria-label={t('close')}
            onClick={() => {
              setPopoverOpen(false)
              triggerRef.current?.focus?.()
            }}
          >
            <IconCloseOutline16 size={14} />
          </IconButton>
        </div>

        {actionError && <p className="omx-task-error" role="alert">{t(errorKey(actionError))}</p>}

        {approvals.map(entry => {
          const isRejecting = rejectingId === entry.id
          return <div key={entry.id} className="omx-approval-card">
            <div className="omx-task-meta">
              {entry.taskTitle && <span className="omx-task-name">{entry.taskTitle}</span>}
              {entry.toolName && <span className="omx-bot-caption">{entry.toolName}</span>}
            </div>
            <p className="omx-task-desc">{resolveApprovalReason(entry, activeLang)}</p>
            <div className="omx-task-actions">
              <Button
                size="xs"
                variant="primary"
                disabled={readOnly || entry.answerable === false || busyKey !== undefined}
                loading={busyKey === `approve:${entry.id}`}
                onClick={() => void runGuarded(`approve:${entry.id}`, () => botsClient.resolveApproval(entry.id, 'allowed-once'))}
              >
                {t('allowOnce')}
              </Button>
              <Button
                ref={el => {
                  if (el) rejectTriggerRefs.current.set(entry.id, el)
                  else rejectTriggerRefs.current.delete(entry.id)
                }}
                size="xs"
                variant={isRejecting ? 'secondary' : 'outline'}
                aria-expanded={isRejecting}
                disabled={readOnly || entry.answerable === false || busyKey !== undefined}
                onClick={() => setRejectingId(prev => (prev === entry.id ? null : entry.id))}
              >
                {t('reject')}
              </Button>
            </div>
            {isRejecting && (
              <ApprovalRejectEditor
                t={t}
                disabled={readOnly || entry.answerable === false}
                loading={busyKey === `reject:${entry.id}`}
                onCancel={() => {
                  setRejectingId(null)
                  rejectTriggerRefs.current.get(entry.id)?.focus?.()
                }}
                onConfirm={reason => void runGuarded(`reject:${entry.id}`, async () => {
                  await botsClient.resolveApproval(entry.id, 'rejected', reason ? { reason } : undefined)
                  if (mountedRef.current) setRejectingId(null)
                })}
              />
            )}
          </div>
        })}

        {paused.map(work => (
          <div key={work.id} className="omx-pause-card" role="group" aria-label={t(pauseReasonLabelKey(work.reason))}>
            <PausedWorkHeading
              workRef={work.ref}
              from={work.fromName ?? botNameById.get(work.from)}
              to={work.toName ?? botNameById.get(work.to)}
            />
            <p className="omx-task-desc">{t(pauseReasonLabelKey(work.reason))}</p>
            {(work.question || work.goal) && <p className="omx-task-sub">{work.question || work.goal}</p>}
            <div className="omx-task-actions">
              <Button
                size="xs"
                variant="primary"
                disabled={readOnly || busyKey !== undefined}
                loading={busyKey === `resume:${work.id}`}
                onClick={() => void runGuarded(`resume:${work.id}`, () => botsClient.resumeWork(work.id, { resumeChain: true }))}
              >
                {t('resumeWork')}
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={readOnly || busyKey !== undefined}
                loading={busyKey === `cancel:${work.id}`}
                onClick={() => void runGuarded(`cancel:${work.id}`, () => botsClient.cancelWork(work.id, {}))}
              >
                {t('cancelWork')}
              </Button>
            </div>
          </div>
        ))}

        {(works.length > 0 || stoppedWorks.length > 0) && <div className="omx-task-section">
          <span className="omx-task-section-title">{t('delegations')}</span>
          {works.map(work => {
            const askKey = askStateLabelKey(work.askState)
            return <div key={work.workId} className="omx-work-card">
              <div className="omx-task-meta">
                {work.ref && <Badge size="sm" variant="neutral">{`#${work.ref}`}</Badge>}
                <span className="omx-task-name">
                  {[botNameById.get(work.fromBotId) ?? work.fromBotId, botNameById.get(work.toBotId) ?? work.toBotId].filter(Boolean).join(' → ')}
                </span>
                <Badge size="sm" variant="default">{t(workStatusLabelKey(work.status))}</Badge>
                {askKey && <Badge size="sm" variant={work.askState === 'answered-delivered' ? 'brand' : 'warning'}>{t(askKey)}</Badge>}
              </div>
              <WorkerLiveMeta t={t} item={work} />
              <div className="omx-task-actions">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={readOnly || busyKey !== undefined}
                  loading={busyKey === `cancel:${work.workId}`}
                  onClick={() => void runGuarded(`cancel:${work.workId}`, () => botsClient.cancelWork(work.workId, {}))}
                >
                  {t('cancelWork')}
                </Button>
              </div>
            </div>
          })}
          {stoppedWorks.map(work => {
            const causeKey = cancelCauseLabelKey(work.cancelCause)
            return <div key={work.workId} className="omx-work-card">
              <div className="omx-task-meta">
                {work.ref && <Badge size="sm" variant="neutral">{`#${work.ref}`}</Badge>}
                <span className="omx-task-name">
                  {[botNameById.get(work.fromBotId) ?? work.fromBotId, botNameById.get(work.toBotId) ?? work.toBotId].filter(Boolean).join(' → ')}
                </span>
                <Badge size="sm" variant="default">{t('stopped')}</Badge>
                {causeKey && <Badge size="sm" variant="neutral">{t(causeKey)}</Badge>}
              </div>
            </div>
          })}
        </div>}

        {tasks.length > 0 && <div className="omx-task-section">
          <span className="omx-task-section-title">{t('tasks')}</span>
          {tasks.map(task => {
            const active = isActiveTask(task)
            const draft = draftByTask[task.id] ?? ''
            const causeKey = cancelCauseLabelKey(task.cancelCause)
            const askKey = active ? askStateLabelKey(task.askState) : undefined
            return <div key={task.id} className="omx-task-card">
              <div className="omx-task-meta">
                <span className="omx-task-name">{task.title}</span>
                <Badge size="sm" variant={taskStatusBadgeVariant(task.status)}>{t(taskStatusLabelKey(task.status))}</Badge>
                <span className="omx-bot-caption">{t(originLabelKey(task.origin))}</span>
                {askKey && <Badge size="sm" variant={task.askState === 'answered-delivered' ? 'brand' : 'warning'}>{t(askKey)}</Badge>}
                {causeKey && <span className="omx-bot-caption">{t(causeKey)}</span>}
              </div>
              {active && <WorkerLiveMeta t={t} item={task} />}
              <div className="omx-task-actions">
                {task.sessionId && task.sessionId !== sessionId && <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setPopoverOpen(false)
                    openSession?.(task.sessionId)
                  }}
                >
                  {t('openTaskSession')}
                </Button>}
                {botsClient?.readTaskReport && <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setPopoverOpen(false)
                    setReportTask(task)
                  }}
                >
                  {t('viewReport')}
                </Button>}
                {active && botsClient?.stopTask && <Button
                  size="xs"
                  variant="outline"
                  leadingIcon={<IconStopFillRegular size={11} />}
                  disabled={readOnly || busyKey !== undefined}
                  loading={busyKey === `stop:${task.id}`}
                  onClick={() => void runGuarded(`stop:${task.id}`, () => botsClient.stopTask(task.id, {}))}
                >
                  {t('stopTask')}
                </Button>}
              </div>
              {active && botsClient?.sendTask && <TaskFollowUpRow
                t={t}
                taskId={task.id}
                draft={draft}
                mode={modeByTask[task.id] ?? 'steer'}
                readOnly={readOnly}
                busyKey={busyKey}
                onDraftChange={value => setDraftByTask(prev => ({ ...prev, [task.id]: value }))}
                onModeChange={value => setModeByTask(prev => ({ ...prev, [task.id]: value }))}
                onSend={() => void handleSendTask(task)}
              />}
            </div>
          })}
        </div>}
      </div>,
      document.body,
    )}

    {reportTask && <TaskReportModal
      open
      task={reportTask}
      botId={match.bot.id}
      readTaskReport={botsClient?.readTaskReport}
      t={t}
      onClose={() => setReportTask(undefined)}
    />}
  </div>
}

export function TaskActionDock({ t, sessionId, useBots, useSessionStatus, hooks, botsClient: botsClientProp, openSession }) {
  const botsClient = botsClientProp ?? hooks?.bots
  const snapshot = useResolvedSnapshot(useBots, botsClient)
  const sessionStatus = useResolvedStatus(useSessionStatus, sessionId)
  const bots = snapshot?.bots ?? []
  const match = ownSession(bots, sessionId)
  const botId = match?.bot?.id
  const scopeKey = `${sessionId ?? ''}:${botId ?? ''}`

  const [lastScopeKey, setLastScopeKey] = useState(scopeKey)
  const [busyKey, setBusyKey] = useState()
  const [actionError, setActionError] = useState()
  const [rejectingId, setRejectingId] = useState(null)
  const [dockOpen, setDockOpen] = useState(false)
  const [dockPos, setDockPos] = useState({ top: 120, left: 16, width: 480, maxHeight: 340 })
  const [scrollFade, setScrollFade] = useState('none')
  const [draftByTask, setDraftByTask] = useState({})
  const [modeByTask, setModeByTask] = useState({})
  const [openSteerTaskId, setOpenSteerTaskId] = useState(null)
  const [approvalIdx, setApprovalIdx] = useState(0)
  const [pausedIdx, setPausedIdx] = useState(0)
  const [ageNow, setAgeNow] = useState(() => Date.now())

  const mountedRef = useRef(true)
  const pillRef = useRef(null)
  const dockPopoverRef = useRef(null)
  const dockListRef = useRef(null)
  const steerTriggerRefs = useRef(new Map())
  const followUpRefs = useRef(new Map())
  const rejectTriggerRefs = useRef(new Map())
  const openerModeRef = useRef(null)
  const [openerMode, setOpenerMode] = useState(null)
  const hoverOpenTimerRef = useRef(null)
  const hoverCloseTimerRef = useRef(null)
  const scopeKeyRef = useRef(scopeKey)
  const scopeVersionRef = useRef(0)
  const inFlightRef = useRef(null)

  function clearHoverTimers() {
    if (hoverOpenTimerRef.current !== null) {
      clearTimeout(hoverOpenTimerRef.current)
      hoverOpenTimerRef.current = null
    }
    if (hoverCloseTimerRef.current !== null) {
      clearTimeout(hoverCloseTimerRef.current)
      hoverCloseTimerRef.current = null
    }
  }

  function updateScrollFade() {
    const listEl = dockListRef.current
    if (!listEl) return
    setScrollFade(computeScrollFadeState(listEl.scrollTop, listEl.clientHeight, listEl.scrollHeight))
  }

  function setOpener(mode) {
    openerModeRef.current = mode
    setOpenerMode(mode)
  }

  function openDock(mode = 'press') {
    if (!dockOpen) setOpener(mode)
    else if (mode === 'press' || mode === 'key') setOpener(mode)
    setDockPos(computeDockPopoverPosition(pillRef.current, dockPopoverRef.current))
    setDockOpen(true)
  }

  function scheduleHoverOpen(event) {
    if (!isHoverCapablePointer(event)) return
    if (hoverCloseTimerRef.current !== null) {
      clearTimeout(hoverCloseTimerRef.current)
      hoverCloseTimerRef.current = null
    }
    if (dockOpen || hoverOpenTimerRef.current !== null) return
    hoverOpenTimerRef.current = setTimeout(() => {
      hoverOpenTimerRef.current = null
      openDock('hover')
    }, WORKER_DOCK_OPEN_DELAY)
  }

  function scheduleHoverClose(event) {
    if (!isHoverCapablePointer(event)) return
    if (openerModeRef.current !== 'hover') return
    if (hoverOpenTimerRef.current !== null) {
      clearTimeout(hoverOpenTimerRef.current)
      hoverOpenTimerRef.current = null
    }
    if (!dockOpen || hoverCloseTimerRef.current !== null) return
    hoverCloseTimerRef.current = setTimeout(() => {
      hoverCloseTimerRef.current = null
      setOpener(null)
      setDockOpen(false)
    }, WORKER_DOCK_CLOSE_DELAY)
  }

  function focusFirstRow() {
    const first = dockListRef.current?.querySelector?.('[data-omx-worker-open]')
    if (first?.focus) {
      first.focus()
      return true
    }
    focusFirstFocusable(dockPopoverRef.current)
    return false
  }

  function handleListKeyDown(event) {
    const target = event.target
    if (target?.closest?.('.omx-worker-row-followup')) return
    const tag = target?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA') return
    const openButtons = [...(dockListRef.current?.querySelectorAll?.('[data-omx-worker-open]') ?? [])]
    if (openButtons.length === 0) return
    const doc = dockListRef.current?.ownerDocument ?? document
    const active = doc?.activeElement
    const currentIndex = openButtons.indexOf(active)
    if (currentIndex === -1) return
    const next = nextWorkerDockListIndex(event.key, currentIndex, openButtons.length)
    if (next === null) return
    event.preventDefault()
    if (next === 'pill') pillRef.current?.focus?.()
    else openButtons[next]?.focus?.()
  }

  if (scopeKeyRef.current !== scopeKey) {
    scopeKeyRef.current = scopeKey
    scopeVersionRef.current += 1
    inFlightRef.current = null
  }

  if (lastScopeKey !== scopeKey) {
    setLastScopeKey(scopeKey)
    clearHoverTimers()
    openerModeRef.current = null
    setOpenerMode(null)
    setBusyKey(undefined)
    setActionError(undefined)
    setRejectingId(null)
    setDockOpen(false)
    setDraftByTask({})
    setModeByTask({})
    setOpenSteerTaskId(null)
    setApprovalIdx(0)
    setPausedIdx(0)
  }

  const activeTasks = match && snapshot
    ? [...tasksForChat(snapshot, sessionId).filter(isActiveTask)].sort(compareWorkerDockItems)
    : []
  const activeWorks = match && snapshot
    ? [...dedupWorksForTasks(worksForBot(snapshot, match.bot.id, match.task), activeTasks)].sort(compareWorkerDockItems)
    : []
  const paused = match && snapshot ? pausedWorksForBot(snapshot, match.bot.id, match.task) : []
  const approvals = match && snapshot ? approvalsForChat(snapshot, sessionId, match.bot.id, match.task) : []
  const hasWorkerDock = activeTasks.length > 0 || activeWorks.length > 0
  const taskHold = useGestureHold(activeTasks, item => item.id, dockOpen, scopeKey)
  const workHold = useGestureHold(activeWorks, item => item.workId, dockOpen, scopeKey)
  const displayedTasks = dockOpen ? taskHold.items : activeTasks
  const displayedWorks = dockOpen ? workHold.items : activeWorks

  useEffect(() => {
    if (approvals.length > 0 && approvalIdx >= approvals.length) {
      setApprovalIdx(Math.max(0, approvals.length - 1))
    }
  }, [approvals.length, approvalIdx])

  useEffect(() => {
    if (paused.length > 0 && pausedIdx >= paused.length) {
      setPausedIdx(Math.max(0, paused.length - 1))
    }
  }, [paused.length, pausedIdx])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearHoverTimers()
    }
  }, [])

  useEffect(() => {
    if (dockOpen && openerModeRef.current === 'key') {
      focusFirstRow()
    }
  }, [dockOpen])

  useEffect(() => {
    if (!dockOpen || !openSteerTaskId) return undefined
    const container = followUpRefs.current.get(openSteerTaskId)
    container?.querySelector?.('input')?.focus?.()
    return undefined
  }, [dockOpen, openSteerTaskId])

  useEffect(() => {
    if (!hasWorkerDock) {
      clearHoverTimers()
      setOpener(null)
      setOpenSteerTaskId(null)
      if (dockOpen) setDockOpen(false)
      return undefined
    }
    if (!dockOpen) {
      setScrollFade('none')
      return undefined
    }
    const updatePos = () => {
      setDockPos(computeDockPopoverPosition(pillRef.current, dockPopoverRef.current))
      updateScrollFade()
    }
    updatePos()
    const rafId = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame(updatePos)
      : null
    let resizeObserver = null
    if (typeof ResizeObserver === 'function' && dockPopoverRef.current) {
      resizeObserver = new ResizeObserver(() => updatePos())
      resizeObserver.observe(dockPopoverRef.current)
    }
    const onKeyDown = event => {
      const doc = dockPopoverRef.current?.ownerDocument ?? document
      const active = doc?.activeElement
      if (event.key === 'Tab') {
        if (openerModeRef.current === 'press' || openerModeRef.current === 'key' || containsNode(dockPopoverRef.current, active)) {
          trapDialogFocus(dockPopoverRef.current, event)
        }
        return
      }
      if (event.key !== 'Escape' || isImeComposing(event)) return
      if (active?.closest?.('.omx-reject-editor')) return
      if (openSteerTaskId !== null && active?.closest?.('.omx-worker-row-followup')) {
        event.preventDefault()
        event.stopPropagation()
        const prevTaskId = openSteerTaskId
        setOpenSteerTaskId(null)
        steerTriggerRefs.current.get(prevTaskId)?.focus?.()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const activeOutsideFocused = Boolean(
        active
        && !containsNode(dockPopoverRef.current, active)
        && active !== pillRef.current
        && active !== doc?.body
        && active !== doc?.documentElement,
      )
      const shouldRestore = openerModeRef.current !== 'hover' || !activeOutsideFocused
      clearHoverTimers()
      setOpener(null)
      setOpenSteerTaskId(null)
      setDockOpen(false)
      if (shouldRestore) pillRef.current?.focus?.()
    }
    const onPointerDown = event => {
      const target = event.target
      if (containsNode(dockPopoverRef.current, target) || containsNode(pillRef.current, target)) return
      clearHoverTimers()
      setOpener(null)
      setOpenSteerTaskId(null)
      setDockOpen(false)
    }
    window.addEventListener('resize', updatePos)
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      if (rafId !== null && typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(rafId)
      resizeObserver?.disconnect?.()
      window.removeEventListener('resize', updatePos)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [dockOpen, hasWorkerDock, openSteerTaskId])

  useEffect(() => {
    if (!dockOpen) return undefined
    setAgeNow(Date.now())
    const timer = setInterval(() => setAgeNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [dockOpen])

  useEffect(() => {
    if (!dockOpen || !hasWorkerDock) return undefined
    const updatePos = () => {
      setDockPos(computeDockPopoverPosition(pillRef.current, dockPopoverRef.current))
      updateScrollFade()
    }
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      const rafId = window.requestAnimationFrame(updatePos)
      return () => window.cancelAnimationFrame(rafId)
    }
    updatePos()
    return undefined
  }, [dockOpen, hasWorkerDock, openSteerTaskId, displayedTasks.length, displayedWorks.length, rejectingId, approvalIdx, pausedIdx])

  const showFirstRunCard = Boolean(
    match?.bot
    && !match.task
    && shouldShowFirstRunBoot(match.bot, snapshot.botActivity?.[match.bot.id], sessionStatus),
  )
  if (!match || !snapshot) return null
  if (!showFirstRunCard && !hasWorkerDock && paused.length === 0 && approvals.length === 0) return null

  const readOnly = snapshot.readOnly === true
  const attachedFirstRunOnly = showFirstRunCard
    && !hasWorkerDock
    && approvals.length === 0
    && paused.length === 0
    && !readOnly
    && !actionError
  const botNameById = new Map(bots.map(b => [b.id, b.name]))
  const activeLang = typeof document !== 'undefined' ? document.documentElement?.lang : ''
  const runningCount = activeTasks.length + activeWorks.length
  const pillGlyph = workerDockPillGlyph(activeTasks, activeWorks, approvals)
  const dockPopoverStyle = {
    '--omnimux-bots-popover-top': `${dockPos.top}px`,
    '--omnimux-bots-popover-left': `${dockPos.left}px`,
    '--omnimux-bots-popover-width': `${dockPos.width}px`,
    '--omnimux-bots-popover-max-height': `${dockPos.maxHeight}px`,
  }

  async function runGuarded(key, fn) {
    if (inFlightRef.current !== null || busyKey !== undefined) return
    const callScopeKey = scopeKeyRef.current
    const callVersion = scopeVersionRef.current
    const callToken = {}
    inFlightRef.current = callToken
    setBusyKey(key)
    setActionError(undefined)
    try {
      return await fn()
    } catch (cause) {
      console.debug?.('omnimux-bots: task UI action failed', cause?.code ?? cause?.message ?? cause)
      if (mountedRef.current && scopeKeyRef.current === callScopeKey && scopeVersionRef.current === callVersion) {
        setActionError(cause?.code ?? 'internal')
      }
      return undefined
    } finally {
      if (inFlightRef.current === callToken) inFlightRef.current = null
      if (mountedRef.current && scopeKeyRef.current === callScopeKey && scopeVersionRef.current === callVersion) {
        setBusyKey(undefined)
      }
    }
  }

  async function handleSendTask(task) {
    if (!botsClient?.sendTask || readOnly) return
    const draft = String(draftByTask[task.id] ?? '')
    const text = draft.trim()
    if (!text) return
    if (inFlightRef.current !== null || busyKey !== undefined) return
    const callScopeKey = scopeKeyRef.current
    const callVersion = scopeVersionRef.current
    const callToken = {}
    inFlightRef.current = callToken
    setBusyKey(`send:${task.id}`)
    setActionError(undefined)
    setDraftByTask(prev => ({ ...prev, [task.id]: '' }))
    const mode = modeByTask[task.id] ?? 'steer'
    try {
      await botsClient.sendTask(task.id, { text, steer: mode !== 'queue', mode })
    } catch (cause) {
      console.debug?.('omnimux-bots: task UI action failed', cause?.code ?? cause?.message ?? cause)
      if (mountedRef.current && scopeKeyRef.current === callScopeKey && scopeVersionRef.current === callVersion) {
        setDraftByTask(prev => ({ ...prev, [task.id]: draft }))
        setActionError(cause?.code ?? 'internal')
      }
    } finally {
      if (inFlightRef.current === callToken) inFlightRef.current = null
      if (mountedRef.current && scopeKeyRef.current === callScopeKey && scopeVersionRef.current === callVersion) {
        setBusyKey(undefined)
      }
    }
  }

  return <section
    className="omx-task-dock"
    aria-label={t('taskDockLabel')}
    data-attached-only={attachedFirstRunOnly ? 'true' : undefined}
  >
    {showFirstRunCard && (
      <FirstRunBootCard
        bot={match.bot}
        activity={snapshot.botActivity?.[match.bot.id]}
        sessionStatus={sessionStatus}
        readOnly={readOnly}
        botsClient={botsClient}
        t={t}
      />
    )}
    {readOnly && <p className="omx-bot-caption">{t('readOnlyWindowHint')}</p>}
    {actionError && <p className="omx-task-error" role="alert">{t(errorKey(actionError))}</p>}

    {hasWorkerDock && <div className="omx-worker-dock-bar">
      <Button
        ref={pillRef}
        size="xs"
        variant="ghost"
        className="omx-worker-dock-pill"
        aria-expanded={dockOpen}
        aria-haspopup="dialog"
        aria-label={t('workerDockTitle')}
        onMouseEnter={scheduleHoverOpen}
        onMouseLeave={scheduleHoverClose}
        onPointerEnter={scheduleHoverOpen}
        onPointerLeave={scheduleHoverClose}
        onKeyDown={event => {
          if (dockOpen && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault()
            focusFirstRow()
          }
        }}
        onClick={event => {
          clearHoverTimers()
          const byKey = event?.detail === 0
          if (dockOpen && !byKey && openerModeRef.current === 'hover') {
            setOpener('press')
            return
          }
          if (dockOpen) {
            setOpener(null)
            setOpenSteerTaskId(null)
            setDockOpen(false)
          } else {
            openDock(byKey ? 'key' : 'press')
          }
        }}
      >
        <WorkerDockGlyph glyph={pillGlyph} chip />
        {approvals.length > 0 && <span className="omx-worker-dock-approvals">
          {t('workerDockApprovals', { count: approvals.length })}
        </span>}
        {runningCount > 0 && <span className="omx-worker-dock-running">
          {t('workerDockRunning', { count: runningCount })}
        </span>}
        <span className="omx-worker-dock-chevron" data-expanded={dockOpen ? 'true' : 'false'} aria-hidden="true">
          <IconChevronUpOutlineRegular size={12} />
        </span>
      </Button>
    </div>}

    {hasWorkerDock && dockOpen && createPortalSafe(
      <div
        ref={dockPopoverRef}
        className="omx-worker-dock-popover"
        role="dialog"
        aria-label={t('workerDockTitle')}
        data-opener={openerMode ?? undefined}
        style={dockPopoverStyle}
        onMouseEnter={() => {
          if (hoverCloseTimerRef.current !== null) {
            clearTimeout(hoverCloseTimerRef.current)
            hoverCloseTimerRef.current = null
          }
          taskHold.bind.onMouseEnter()
          workHold.bind.onMouseEnter()
        }}
        onMouseLeave={event => {
          taskHold.bind.onMouseLeave()
          workHold.bind.onMouseLeave()
          scheduleHoverClose(event)
        }}
        onPointerEnter={event => {
          if (isHoverCapablePointer(event) && hoverCloseTimerRef.current !== null) {
            clearTimeout(hoverCloseTimerRef.current)
            hoverCloseTimerRef.current = null
          }
        }}
        onPointerLeave={scheduleHoverClose}
        onPointerDown={() => {
          taskHold.bind.onPointerDown()
          workHold.bind.onPointerDown()
        }}
        onPointerUp={() => {
          taskHold.bind.onPointerUp()
          workHold.bind.onPointerUp()
        }}
        onPointerCancel={() => {
          taskHold.bind.onPointerCancel()
          workHold.bind.onPointerCancel()
        }}
        onFocusCapture={() => {
          taskHold.bind.onFocusCapture()
          workHold.bind.onFocusCapture()
        }}
        onBlurCapture={event => {
          taskHold.bind.onBlurCapture(event)
          workHold.bind.onBlurCapture(event)
        }}
      >
        {readOnly && <div className="omx-worker-dock-readonly-bar">
          <Badge size="sm" variant="neutral">{t('readonly')}</Badge>
        </div>}

        <div
          ref={dockListRef}
          className="omx-worker-dock-list"
          data-scroll-fade={scrollFade}
          onScroll={updateScrollFade}
          onKeyDown={handleListKeyDown}
        >
          {displayedTasks.map(task => {
            const draft = draftByTask[task.id] ?? ''
            const askKey = askStateLabelKey(task.askState)
            const canOpenTask = Boolean(task.sessionId && task.sessionId !== sessionId && openSession)
            const ageText = formatRelativeAge(task.turnStartedAt ?? task.updatedAt ?? task.startedAt ?? task.createdAt, t, ageNow)
            const followUpOpen = openSteerTaskId === task.id
            const glyph = workerDockItemGlyph(task)
            const hasTaskActions = Boolean(botsClient?.sendTask || botsClient?.stopTask)
            const actionCount = (botsClient?.sendTask ? 1 : 0) + (botsClient?.stopTask ? 1 : 0)
            const actionsPinned = followUpOpen || busyKey === `stop:${task.id}`
            const showDetail = task.status !== 'running' || Boolean(askKey) || Boolean(task.model) || Boolean(task.liveTool?.name)
            const rowBody = <>
              <span className="omx-worker-row-icon">
                <WorkerDockGlyph glyph={glyph} />
              </span>
              <span className="omx-worker-row-body">
                <span className="omx-worker-row-head">
                  <span className="omx-task-name" title={task.title}>
                    <span className="omx-task-name-text">{task.title}</span>
                  </span>
                  {ageText && <span className="omx-worker-age">{ageText}</span>}
                </span>
                {showDetail && <span className="omx-worker-row-detail">
                  {task.status !== 'running' && (
                    <span data-urgent={task.status === 'waiting_approval' ? 'true' : undefined}>
                      {t(taskStatusLabelKey(task.status))}
                    </span>
                  )}
                  {askKey && (
                    <span data-urgent={task.askState === 'awaiting-answer' ? 'true' : undefined}>
                      {t(askKey)}
                    </span>
                  )}
                  <WorkerLiveMeta inline t={t} item={task} />
                </span>}
              </span>
            </>
            return <div
              key={task.id}
              className="omx-task-card omx-worker-row-compact omx-worker-row"
              data-worker-row-id={task.id}
              data-has-actions={hasTaskActions ? 'true' : 'false'}
              data-action-count={String(actionCount)}
              data-actions-visible={actionsPinned ? 'true' : 'false'}
            >
              <div className="omx-worker-row-line">
                {canOpenTask ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    staticScale
                    className="omx-worker-row-main omx-worker-row-open"
                    data-omx-worker-open={task.id}
                    aria-label={`${t('openTaskSession')} ${task.title}`}
                    onClick={() => {
                      clearHoverTimers()
                      setOpener(null)
                      setOpenSteerTaskId(null)
                      setDockOpen(false)
                      openSession(task.sessionId)
                    }}
                  >
                    {rowBody}
                  </Button>
                ) : (
                  <div className="omx-worker-row-main omx-worker-row-static">
                    {rowBody}
                  </div>
                )}
                {hasTaskActions && <div className="omx-worker-row-actions" onClick={event => event.stopPropagation()}>
                  {botsClient?.sendTask && <Button
                    ref={el => {
                      if (el) steerTriggerRefs.current.set(task.id, el)
                      else steerTriggerRefs.current.delete(task.id)
                    }}
                    size="xs"
                    variant="ghost"
                    className="omx-worker-action-btn"
                    aria-expanded={followUpOpen}
                    disabled={readOnly}
                    onClick={() => {
                      setOpener('press')
                      setOpenSteerTaskId(prev => (prev === task.id ? null : task.id))
                    }}
                  >
                    {t('workerDockSteerToggle')}
                  </Button>}
                  {botsClient?.stopTask && <Button
                    size="xs"
                    variant="ghost"
                    className="omx-worker-action-btn omx-worker-action-danger"
                    leadingIcon={<IconStopFillRegular size={11} />}
                    disabled={readOnly || busyKey !== undefined}
                    loading={busyKey === `stop:${task.id}`}
                    onClick={() => {
                      const callScopeKey = scopeKeyRef.current
                      const callVersion = scopeVersionRef.current
                      void runGuarded(`stop:${task.id}`, async () => {
                        await botsClient.stopTask(task.id, {})
                        if (scopeKeyRef.current === callScopeKey && scopeVersionRef.current === callVersion) {
                          taskHold.releaseId(task.id)
                        }
                      })
                    }}
                  >
                    {t('stopTask')}
                  </Button>}
                </div>}
              </div>
              {botsClient?.sendTask && followUpOpen && <div
                ref={el => {
                  if (el) followUpRefs.current.set(task.id, el)
                  else followUpRefs.current.delete(task.id)
                }}
                className="omx-worker-row-followup"
                onClick={event => event.stopPropagation()}
              >
                <TaskFollowUpRow
                  t={t}
                  taskId={task.id}
                  draft={draft}
                  mode={modeByTask[task.id] ?? 'steer'}
                  readOnly={readOnly}
                  busyKey={busyKey}
                  onDraftChange={value => setDraftByTask(prev => ({ ...prev, [task.id]: value }))}
                  onModeChange={value => setModeByTask(prev => ({ ...prev, [task.id]: value }))}
                  onSend={() => void handleSendTask(task)}
                />
              </div>}
            </div>
          })}

          {displayedTasks.length > 0 && displayedWorks.length > 0 && (
            <div className="omx-worker-dock-group-label" aria-hidden="true">
              {t('delegations')}
            </div>
          )}

          {displayedWorks.map(work => {
            const askKey = askStateLabelKey(work.askState)
            const canOpenWork = Boolean(work.sessionId && work.sessionId !== sessionId && openSession)
            const ageText = formatRelativeAge(work.turnStartedAt ?? work.updatedAt ?? work.startedAt ?? work.createdAt, t, ageNow)
            const participants = [botNameById.get(work.fromBotId) ?? work.fromBotId, botNameById.get(work.toBotId) ?? work.toBotId].filter(Boolean).join(' → ')
            const glyph = workerDockItemGlyph(work)
            const hasWorkActions = Boolean(botsClient?.cancelWork)
            const workBusy = busyKey === `cancel:${work.workId}`
            const showDetail = work.status !== 'running' || Boolean(askKey) || Boolean(work.model) || Boolean(work.liveTool?.name)
            const rowBody = <>
              <span className="omx-worker-row-icon">
                <WorkerDockGlyph glyph={glyph} />
              </span>
              <span className="omx-worker-row-body">
                <span className="omx-worker-row-head">
                  {work.ref && <span className="omx-worker-ref">{`#${work.ref}`}</span>}
                  <span className="omx-task-name" title={participants}>
                    <span className="omx-task-name-text">{participants}</span>
                  </span>
                  {ageText && <span className="omx-worker-age">{ageText}</span>}
                </span>
                {showDetail && <span className="omx-worker-row-detail">
                  {work.status !== 'running' && (
                    <span data-urgent={work.status === 'paused' ? 'true' : undefined}>
                      {t(workStatusLabelKey(work.status))}
                    </span>
                  )}
                  {askKey && (
                    <span data-urgent={work.askState === 'awaiting-answer' ? 'true' : undefined}>
                      {t(askKey)}
                    </span>
                  )}
                  <WorkerLiveMeta inline t={t} item={work} />
                </span>}
              </span>
            </>
            return <div
              key={work.workId}
              className="omx-work-card omx-worker-row-compact omx-worker-row"
              data-worker-row-id={work.workId}
              data-has-actions={hasWorkActions ? 'true' : 'false'}
              data-action-count={hasWorkActions ? '1' : '0'}
              data-actions-visible={workBusy ? 'true' : 'false'}
            >
              <div className="omx-worker-row-line">
                {canOpenWork ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    staticScale
                    className="omx-worker-row-main omx-worker-row-open"
                    data-omx-worker-open={work.workId}
                    aria-label={`${t('openTaskSession')} ${participants}`}
                    onClick={() => {
                      clearHoverTimers()
                      setOpener(null)
                      setOpenSteerTaskId(null)
                      setDockOpen(false)
                      openSession(work.sessionId)
                    }}
                  >
                    {rowBody}
                  </Button>
                ) : (
                  <div className="omx-worker-row-main omx-worker-row-static">
                    {rowBody}
                  </div>
                )}
                {hasWorkActions && <div className="omx-worker-row-actions" onClick={event => event.stopPropagation()}>
                  <Button
                    size="xs"
                    variant="ghost"
                    className="omx-worker-action-btn omx-worker-action-danger"
                    disabled={readOnly || busyKey !== undefined}
                    loading={workBusy}
                    onClick={() => {
                      const callScopeKey = scopeKeyRef.current
                      const callVersion = scopeVersionRef.current
                      void runGuarded(`cancel:${work.workId}`, async () => {
                        await botsClient.cancelWork(work.workId, {})
                        if (scopeKeyRef.current === callScopeKey && scopeVersionRef.current === callVersion) {
                          workHold.releaseId(work.workId)
                        }
                      })
                    }}
                  >
                    {t('cancelWork')}
                  </Button>
                </div>}
              </div>
            </div>
          })}
        </div>
      </div>,
      document.body,
    )}

    {approvals.length > 0 && (() => {
      const clampedIdx = Math.min(approvalIdx, approvals.length - 1)
      const entry = approvals[clampedIdx]
      const isRejecting = rejectingId === entry.id
      return <div key={entry.id} className="omx-approval-card">
        <div className="omx-dock-card-head">
          <div className="omx-task-meta">
            {entry.botId && <span className="omx-task-name">{botNameById.get(entry.botId) ?? entry.botId}</span>}
            {entry.taskTitle && <span className="omx-bot-caption">{entry.taskTitle}</span>}
            {entry.toolName && <span className="omx-bot-caption">{entry.toolName}</span>}
          </div>
          {approvals.length > 1 && (
            <div className="omx-dock-switcher">
              <Button
                size="xs"
                variant="ghost"
                staticScale
                aria-label={t('dockSwitcherPrev')}
                onClick={() => setApprovalIdx((clampedIdx - 1 + approvals.length) % approvals.length)}
              >
                ‹
              </Button>
              <span className="omx-dock-counter">{t('dockSwitcherCounter', { current: clampedIdx + 1, total: approvals.length })}</span>
              <Button
                size="xs"
                variant="ghost"
                staticScale
                aria-label={t('dockSwitcherNext')}
                onClick={() => setApprovalIdx((clampedIdx + 1) % approvals.length)}
              >
                ›
              </Button>
            </div>
          )}
        </div>
        <p className="omx-task-desc">{resolveApprovalReason(entry, activeLang)}</p>
        <div className="omx-task-actions">
          <Button
            size="xs"
            variant="primary"
            disabled={readOnly || entry.answerable === false || busyKey !== undefined}
            loading={busyKey === `approve:${entry.id}`}
            onClick={() => void runGuarded(`approve:${entry.id}`, () => botsClient.resolveApproval(entry.id, 'allowed-once'))}
          >
            {t('allowOnce')}
          </Button>
          <Button
            ref={el => {
              if (el) rejectTriggerRefs.current.set(entry.id, el)
              else rejectTriggerRefs.current.delete(entry.id)
            }}
            size="xs"
            variant={isRejecting ? 'secondary' : 'outline'}
            aria-expanded={isRejecting}
            disabled={readOnly || entry.answerable === false || busyKey !== undefined}
            onClick={() => setRejectingId(prev => (prev === entry.id ? null : entry.id))}
          >
            {t('reject')}
          </Button>
        </div>
        {isRejecting && (
          <ApprovalRejectEditor
            t={t}
            disabled={readOnly || entry.answerable === false}
            loading={busyKey === `reject:${entry.id}`}
            onCancel={() => {
              setRejectingId(null)
              rejectTriggerRefs.current.get(entry.id)?.focus?.()
            }}
            onConfirm={reason => void runGuarded(`reject:${entry.id}`, async () => {
              await botsClient.resolveApproval(entry.id, 'rejected', reason ? { reason } : undefined)
              if (mountedRef.current) setRejectingId(null)
            })}
          />
        )}
      </div>
    })()}

    {paused.length > 0 && (() => {
      const clampedIdx = Math.min(pausedIdx, paused.length - 1)
      const work = paused[clampedIdx]
      return (
        <div key={work.id} className="omx-pause-card" role="group" aria-label={t(pauseReasonLabelKey(work.reason))}>
          <div className="omx-dock-card-head">
            <PausedWorkHeading
              workRef={work.ref}
              from={work.fromName ?? botNameById.get(work.from)}
              to={work.toName ?? botNameById.get(work.to)}
            />
            {paused.length > 1 && (
              <div className="omx-dock-switcher">
                <Button
                  size="xs"
                  variant="ghost"
                  staticScale
                  aria-label={t('dockSwitcherPrev')}
                  onClick={() => setPausedIdx((clampedIdx - 1 + paused.length) % paused.length)}
                >
                  ‹
                </Button>
                <span className="omx-dock-counter">{t('dockSwitcherCounter', { current: clampedIdx + 1, total: paused.length })}</span>
                <Button
                  size="xs"
                  variant="ghost"
                  staticScale
                  aria-label={t('dockSwitcherNext')}
                  onClick={() => setPausedIdx((clampedIdx + 1) % paused.length)}
                >
                  ›
                </Button>
              </div>
            )}
          </div>
          <p className="omx-task-desc">{t(pauseReasonLabelKey(work.reason))}</p>
          {(work.question || work.goal) && <p className="omx-task-sub">{work.question || work.goal}</p>}
          <div className="omx-task-actions">
            <Button
              size="xs"
              variant="primary"
              disabled={readOnly || busyKey !== undefined}
              loading={busyKey === `resume:${work.id}`}
              onClick={() => void runGuarded(`resume:${work.id}`, () => botsClient.resumeWork(work.id, { resumeChain: true }))}
            >
              {t('resumeWork')}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={readOnly || busyKey !== undefined}
              loading={busyKey === `cancel:${work.id}`}
              onClick={() => void runGuarded(`cancel:${work.id}`, () => botsClient.cancelWork(work.id, {}))}
            >
              {t('cancelWork')}
            </Button>
          </div>
        </div>
      )
    })()}
  </section>
}

export function BotComposerModelPill({ t, sessionId, useBots, hooks, botsClient: botsClientProp, openDetails }) {
  const botsClient = botsClientProp ?? hooks?.bots
  const snapshot = useResolvedSnapshot(useBots, botsClient)
  const bots = snapshot?.bots ?? []
  const match = ownSession(bots, sessionId)
  const rawRef = String(match?.bot?.model || match?.bot?.appliedModel || '').trim()
  if (!match?.bot || !rawRef.startsWith('local-')) return null

  const slash = rawRef.indexOf('/')
  const routeId = slash > 0 ? rawRef.slice(0, slash) : rawRef
  const modelId = slash > 0 ? rawRef.slice(slash + 1) : 'default'
  const localAgents = snapshot?.localAgents ?? {}
  const entries = [
    ...(Array.isArray(localAgents.builtIn) ? localAgents.builtIn : []),
    ...(Array.isArray(localAgents.custom) ? localAgents.custom : []),
    ...(Array.isArray(localAgents.profiles) ? localAgents.profiles : []),
  ]
  const engineEntry = entries.find(item => item && (item.route === routeId || item.id === routeId))
  const engineLabel = engineEntry?.name || routeId.replace(/^local-(?:acp-)?/, '')
  const displayLabel = modelId && modelId !== 'default' ? `${engineLabel} / ${modelId}` : engineLabel
  const tooltip = typeof t === 'function' ? t('botLocalEngineTooltip') : engineLabel

  return (
    <Button
      size="xs"
      variant="ghost"
      className="omx-bot-composer-model-pill"
      data-omx-bot-local-model="true"
      leadingIcon={<IconAgentPresetOutlineRegular size={14} aria-hidden="true" />}
      title={tooltip}
      aria-label={`${displayLabel} (${tooltip})`}
      onClick={() => openDetails?.(sessionId)}
    >
      <span className="omx-bot-composer-model-pill-label">{displayLabel}</span>
    </Button>
  )
}
