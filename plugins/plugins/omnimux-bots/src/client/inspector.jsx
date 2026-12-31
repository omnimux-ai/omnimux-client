import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Badge, Button, DropdownSelect, EmptyState,
  IconButton, IconCloseOutline16, IconEditOutline16, IconTrashOutline16, InputField, Tabs,
} from 'dsh-ui-kit'
import { hasDesktopFilePicker, requestFilePicker } from 'dsh-ui-kit/native-file-picker'
import {
  IconChecklistOutlineRegular, IconSettingsOutlineRegular, IconShieldOutlineRegular,
  IconStopFillRegular, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { BOT_NAME_MAX, BOT_ROLE_MAX, DEFAULT_BOT_COLORS, EFFORT_LEVELS, MAX_EXTRA_DIRS } from '../protocol.js'
import { encodeAvatarShape, randomAvatarDna } from '../avatar.js'
import { isImeComposing, resolveBotColorLabel } from './a11y-helpers.js'
import { BotAvatar } from './avatar-art.jsx'
import { buildModelOptions } from './model-options.js'
import { ApprovalRejectEditor } from './AttentionInbox.jsx'
import {
  BotFormModal, CommandError, CreateDialog, DeleteBotConfirmModal, TaskReportModal, errorKey, useBotCommand,
} from './commands.jsx'
import { MemoryPanel } from './MemoryPanel.jsx'
import { PermissionPicker } from './PermissionPicker.jsx'
import { EnvProbeReadout } from './RuntimeEnvsPanel.jsx'
import { TeamSettingsDialog } from './TeamSettingsDialog.jsx'
import {
  approvalsForChat, askStateLabelKey, cancelCauseLabelKey,
  formatWaitingDuration, isActiveTask, isMainBot, ownSession,
  pausedWorksForBot, resolveApprovalReason, stoppedWorksForBot, worksForBot,
} from './store.js'
import {
  originLabelKey, PausedWorkHeading, pauseReasonLabelKey, taskStatusBadgeVariant,
  taskStatusLabelKey, WorkerLiveMeta, workStatusLabelKey,
} from './TaskHeaderBar.jsx'
import { InsetGroup, PanelCompactRow, PanelSection, PanelStickyHeader } from './PanelPrimitives.jsx'
import { PART_ICON, SessionRow, taskStatus } from './tree.jsx'

const TERMINAL_TASK_STATUSES = new Set(['done', 'failed', 'stopped'])
const OVERVIEW_FOLD_LIMIT = 5

function engineFamilyOf(modelRef, catalogModels = []) {
  if (!modelRef) return 'api'
  if (String(modelRef).startsWith('local-')) return 'local'
  const meta = Array.isArray(catalogModels) ? catalogModels.find(item => item?.ref === modelRef) : undefined
  return meta?.isLocal === true ? 'local' : 'api'
}

export function BotInspector({ t, useTabInfo, useBots, useSessionStatus, hooks, botsClient: botsClientProp, openSession, run, readCatalogs }) {
  const { tab } = useTabInfo()
  const sessionId = tab.navigation.params?.sessionId
  const snapshot = useBots(state => state)
  const { bots = [], mainBotIds = [], sections = [], rooms = [], privateArchives = [], envProfiles = [], localAgents, waiting = {} } = snapshot
  const match = ownSession(bots, sessionId)
  const statuses = useSessionStatus(state => state)
  const status = statuses?.get?.(sessionId)
  const botsClient = botsClientProp ?? hooks?.bots
  const resolvedReadCatalogs = readCatalogs ?? botsClient?.readCatalogs

  const [activeTab, setActiveTab] = useState('overview')
  const [newTask, setNewTask] = useState(false)
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [teamSettingsOpen, setTeamSettingsOpen] = useState(false)
  const [teamSettingsTab, setTeamSettingsTab] = useState('privacy')
  const [reportTask, setReportTask] = useState()
  const [taskBusyKey, setTaskBusyKey] = useState()
  const [taskActionError, setTaskActionError] = useState()
  const [rejectingApprovalId, setRejectingApprovalId] = useState(null)
  const [closeGuard, setCloseGuard] = useState(null)
  const [catalogs, setCatalogs] = useState({ models: [], agentPresets: [], permissions: { options: [] } })
  const [soulEditing, setSoulEditing] = useState(false)
  const [soulDraft, setSoulDraft] = useState('')
  const [pendingModel, setPendingModel] = useState()
  const [stagedModelSwitch, setStagedModelSwitch] = useState(null)
  const [pendingPrivate, setPendingPrivate] = useState()
  const [nameDraft, setNameDraft] = useState('')
  const [roleDraft, setRoleDraft] = useState('')
  const [workDirDraft, setWorkDirDraft] = useState('')
  const [extraDirInput, setExtraDirInput] = useState('')
  const [skillDirInput, setSkillDirInput] = useState('')
  const [skillScanState, setSkillScanState] = useState({ status: 'idle', skills: [], warnings: [], error: '' })
  const [envCheckBusy, setEnvCheckBusy] = useState(false)
  const [envCheckError, setEnvCheckError] = useState('')
  const [showAllNeedsYou, setShowAllNeedsYou] = useState(false)
  const [showAllRunning, setShowAllRunning] = useState(false)
  const [lastBotSyncStamp, setLastBotSyncStamp] = useState('')

  const { busy, error, dismissError, submit } = useBotCommand(run)
  const botId = match?.bot?.id
  const scopeKey = `${sessionId ?? ''}:${botId ?? ''}`
  const [lastScopeKey, setLastScopeKey] = useState(scopeKey)
  const mountedRef = useRef(true)
  const scopeKeyRef = useRef(scopeKey)
  const scopeVersionRef = useRef(0)
  const envCheckSeqRef = useRef(0)
  const taskInFlightRef = useRef(null)
  const skipBlurCommitRef = useRef(null)
  const extraDirsRef = useRef([])
  const skillDirsRef = useRef([])
  const rejectTriggerRefs = useRef(new Map())
  extraDirsRef.current = Array.isArray(match?.bot?.extraDirs) ? match.bot.extraDirs : []
  skillDirsRef.current = Array.isArray(match?.bot?.skillDirs) ? match.bot.skillDirs : []
  const lastBotModelRef = useRef(match?.bot?.model)
  if (lastBotModelRef.current !== match?.bot?.model) {
    lastBotModelRef.current = match?.bot?.model
    if (stagedModelSwitch !== null) setStagedModelSwitch(null)
  }

  if (scopeKeyRef.current !== scopeKey) {
    scopeKeyRef.current = scopeKey
    scopeVersionRef.current += 1
    envCheckSeqRef.current += 1
    taskInFlightRef.current = null
  }

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  if (lastScopeKey !== scopeKey) {
    setLastScopeKey(scopeKey)
    setNewTask(false)
    setEditing(false)
    setDeleting(false)
    setTeamSettingsOpen(false)
    setTeamSettingsTab('privacy')
    setReportTask(undefined)
    setTaskBusyKey(undefined)
    setTaskActionError(undefined)
    setRejectingApprovalId(null)
    setCloseGuard(null)
    setSoulEditing(false)
    setSoulDraft('')
    setPendingModel(undefined)
    setStagedModelSwitch(null)
    setPendingPrivate(undefined)
    setExtraDirInput('')
    setSkillDirInput('')
    setSkillScanState({ status: 'idle', skills: [], warnings: [], error: '' })
    setEnvCheckBusy(false)
    setEnvCheckError('')
    setShowAllNeedsYou(false)
    setShowAllRunning(false)
  }

  const [lastSkillDirsSig, setLastSkillDirsSig] = useState('')
  const botSkillDirsSig = match ? `${match.bot.id}:${JSON.stringify(match.bot.skillDirs ?? [])}` : ''
  if (match && lastSkillDirsSig !== botSkillDirsSig) {
    setLastSkillDirsSig(botSkillDirsSig)
    if (skillScanState.status !== 'idle') {
      setSkillScanState({ status: 'idle', skills: [], warnings: [], error: '' })
    }
  }

  const botSyncStamp = match ? `${match.bot.id}:${match.bot.name ?? ''}:${match.bot.role ?? ''}:${match.bot.workDir ?? ''}` : ''
  if (match && lastBotSyncStamp !== botSyncStamp) {
    setLastBotSyncStamp(botSyncStamp)
    setNameDraft(match.bot.name ?? '')
    setRoleDraft(match.bot.role ?? '')
    setWorkDirDraft(match.bot.workDir ?? '')
  }

  useEffect(() => {
    if (activeTab !== 'settings' || typeof resolvedReadCatalogs !== 'function') return
    let cancelled = false
    resolvedReadCatalogs({ fresh: true, fit: true }).then(data => {
      if (!cancelled && data) setCatalogs(data)
    }).catch(err => {
      if (!cancelled) console.debug?.('omnimux-bots: inspector catalog load skipped', err?.code ?? err?.message)
    })
    return () => { cancelled = true }
  }, [activeTab, resolvedReadCatalogs])

  const modelOptions = useMemo(
    () => buildModelOptions(catalogs.models, match?.bot?.model, t),
    [catalogs.models, match?.bot?.model, t],
  )

  const selectedModelMeta = useMemo(
    () => (catalogs.models ?? []).find(item => item.ref === match?.bot?.model),
    [catalogs.models, match?.bot?.model],
  )
  const isLocalModel = Boolean(match?.bot?.model && (match.bot.model.startsWith('local-') || selectedModelMeta?.isLocal === true))
  const hideEffort = isLocalModel && !(selectedModelMeta?.reasoning?.efforts?.length > 0)

  const effortOptions = useMemo(() => {
    const raw = selectedModelMeta?.reasoning?.efforts?.length
      ? selectedModelMeta.reasoning.efforts
      : (isLocalModel ? [] : EFFORT_LEVELS.map(id => ({ id, name: id })))
    const opts = [{ value: '', label: t('effortDefault') }]
    const seen = new Set([''])
    for (const item of raw) {
      if (!item?.id || seen.has(item.id)) continue
      seen.add(item.id)
      opts.push({ value: item.id, label: item.name || item.id })
    }
    if (!hideEffort && match?.bot?.effort && !seen.has(match.bot.effort)) {
      opts.push({ value: match.bot.effort, label: match.bot.effort })
    }
    return opts
  }, [selectedModelMeta, isLocalModel, hideEffort, match?.bot?.effort, t])

  const presetOptions = useMemo(() => {
    const opts = [{ value: '', label: t('agentPresetDefault') }]
    const seen = new Set([''])
    for (const item of catalogs.agentPresets ?? []) {
      if (!item?.id || seen.has(item.id)) continue
      seen.add(item.id)
      const baseLabel = item.name || item.id
      opts.push({
        value: item.id,
        label: item.broken ? `${baseLabel} (${t('presetBroken')})` : baseLabel,
        disabled: Boolean(item.broken),
      })
    }
    if (match?.bot?.agentPreset && !seen.has(match.bot.agentPreset)) {
      opts.push({ value: match.bot.agentPreset, label: match.bot.agentPreset })
    }
    return opts
  }, [catalogs.agentPresets, match?.bot?.agentPreset, t])

  const sectionOptions = useMemo(() => [
    { value: '', label: t('sectionNone') },
    ...[...sections].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(sec => ({
      value: sec.id,
      label: sec.name,
    })),
  ], [sections, t])

  const activeThread = match ? (match.task ?? match.bot) : null
  const hasSegmentsTab = Boolean(activeThread && (activeThread.segments?.length ?? 0) > 0)
  const effectiveTab = activeTab === 'segments' && !hasSegmentsTab ? 'overview' : activeTab

  useEffect(() => {
    if (activeTab === 'segments' && !hasSegmentsTab) {
      setActiveTab('overview')
    }
  }, [activeTab, hasSegmentsTab])

  if (!match) return <div className="omx-bot-inspector">{t('unavailable')}</div>

  const { bot, task, current } = match
  const thread = task ?? bot
  const isMain = isMainBot(snapshot, bot.id)
  const isPrivate = bot.private === true
  const inGroup = rooms.some(r => Array.isArray(r.members) && r.members.includes(bot.id))
  const hasExtraDirs = Array.isArray(bot.extraDirs) && bot.extraDirs.length > 0
  const hasDedicatedDir = typeof bot.workDir === 'string' && bot.workDir.trim() !== ''
  const privacyToggleBlocker = !isPrivate
    ? (isMain
        ? t('privacyMainBlocked')
        : (inGroup
            ? t('privacyGroupBlocked')
            : (hasExtraDirs
                ? t('privacyExtraDirsBlocked')
                : (!hasDedicatedDir ? t('privacyWorkDirRequired') : undefined))))
    : undefined
  const otherNonPrivate = bots.filter(entry => entry.id !== bot.id && entry.private !== true)
  const hasOtherMain = mainBotIds.some(id => id !== bot.id)
  const deleteBlocked = isMain && otherNonPrivate.length > 0
  const canChangeTask = task && current && !TERMINAL_TASK_STATUSES.has(task.status) && !status?.running && !status?.pendingInteraction
  const snapshotTaskById = new Map((snapshot.tasks ?? []).map(item => [item.id, item]))
  const visibleTasks = (bot.tasks ?? [])
    .filter(item => item.sessionId)
    .map(item => {
      const view = snapshotTaskById.get(item.id)
      return view ? { ...item, cancelCause: view.cancelCause ?? item.cancelCause, askState: view.askState } : item
    })
  const activeBotTasks = visibleTasks.filter(isActiveTask)
  const completedBotTasks = visibleTasks.filter(item => !isActiveTask(item))
  const botWorks = worksForBot(snapshot, bot.id)
  const botStoppedWorks = stoppedWorksForBot(snapshot, bot.id)
  const botPaused = pausedWorksForBot(snapshot, bot.id)
  const botApprovals = approvalsForChat(snapshot, sessionId, bot.id, task)
  const waitingEntry = waiting?.[bot.id]
  const readOnly = snapshot.readOnly === true
  const botById = new Map(bots.map(b => [b.id, b]))
  const botNameById = new Map(bots.map(b => [b.id, b.name]))
  const workById = new Map((snapshot.works ?? []).map(w => [w.workId, w]))
  const activeLang = typeof document !== 'undefined' ? document.documentElement?.lang : ''
  const isForegroundRunning = Boolean(current && !task && status?.running)
  const partIds = [...(thread.segments ?? []).map(part => part.sessionId), thread.sessionId]

  async function runTaskAction(key, fn) {
    if (taskInFlightRef.current !== null || taskBusyKey !== undefined) return
    const callScopeKey = scopeKeyRef.current
    const callVersion = scopeVersionRef.current
    const callToken = {}
    taskInFlightRef.current = callToken
    setTaskBusyKey(key)
    setTaskActionError(undefined)
    try {
      return await fn()
    } catch (cause) {
      if (mountedRef.current && scopeKeyRef.current === callScopeKey && scopeVersionRef.current === callVersion) {
        setTaskActionError(cause?.code ?? 'internal')
      }
      return undefined
    } finally {
      if (taskInFlightRef.current === callToken) taskInFlightRef.current = null
      if (mountedRef.current && scopeKeyRef.current === callScopeKey && scopeVersionRef.current === callVersion) {
        setTaskBusyKey(undefined)
      }
    }
  }

  function changeTask(action, extra = {}) {
    void submit(
      { action, botId: bot.id, taskId: task.id, expectedSessionId: sessionId, ...extra },
      result => {
        if (action === 'finishTask') setCloseGuard(null)
        if (action === 'nextPart') openSession(result.sessionId, { details: true, from: sessionId })
      },
      cause => {
        if (action === 'finishTask' && cause?.details?.kind === 'close_guard') {
          setCloseGuard(cause.details)
          return true
        }
        return false
      },
    )
  }

  const uniqueWorkIds = new Set([
    ...botWorks.map(w => w.workId ?? w.id).filter(Boolean),
    ...botPaused.map(w => w.id ?? w.workId).filter(Boolean),
  ])
  const tabItems = [
    { id: 'overview', label: t('tabOverview') },
    { id: 'tasks', label: t('tabTasks'), badge: (visibleTasks.length + uniqueWorkIds.size + botApprovals.length) || undefined },
    { id: 'memory', label: t('tabMemory') },
    ...(hasSegmentsTab ? [{ id: 'segments', label: t('tabSegments'), badge: partIds.length }] : []),
    { id: 'settings', label: t('tabSettings') },
  ]

  const taskState = task ? (current ? taskStatus(task, status) : 'historical') : undefined
  const waitingWaits = Array.isArray(waitingEntry?.waits) ? waitingEntry.waits : []
  const needsYouTotal = botApprovals.length + botPaused.length + waitingWaits.length
  const runningItems = [
    ...activeBotTasks.map(item => ({ kind: 'task', id: `task:${item.id}`, item })),
    ...botWorks.map(item => ({ kind: 'work', id: `work:${item.workId}`, item })),
  ]
  const nonApprovalUrgent = [
    ...botPaused.map(item => ({ kind: 'paused', id: `paused:${item.id}`, item })),
    ...waitingWaits.map(item => ({ kind: 'wait', id: `wait:${item.id}`, item })),
  ]
  const visibleNonApprovalUrgent = showAllNeedsYou || nonApprovalUrgent.length <= OVERVIEW_FOLD_LIMIT
    ? nonApprovalUrgent
    : nonApprovalUrgent.slice(0, OVERVIEW_FOLD_LIMIT)
  const hiddenNeedsYouCount = nonApprovalUrgent.length - visibleNonApprovalUrgent.length
  const visibleRunningItems = showAllRunning || runningItems.length <= OVERVIEW_FOLD_LIMIT
    ? runningItems
    : runningItems.slice(0, OVERVIEW_FOLD_LIMIT)
  const hiddenRunningCount = runningItems.length - visibleRunningItems.length

  const runningCount = activeBotTasks.length + botWorks.length + (isForegroundRunning ? 1 : 0)
  const liveDotState = needsYouTotal > 0 ? 'waiting' : (runningCount > 0 ? 'running' : 'idle')
  const liveStatusParts = []
  if (botApprovals.length > 0) liveStatusParts.push(t('inspectorStatusApprovals', { count: botApprovals.length }))
  else if (botPaused.length > 0) liveStatusParts.push(t('inspectorStatusPaused', { count: botPaused.length }))
  else if (waitingWaits.length > 0) liveStatusParts.push(t('inspectorStatusWaiting', { count: waitingWaits.length }))
  if (runningCount > 0) liveStatusParts.push(t('inspectorStatusRunning', { count: runningCount }))
  const liveStatusText = liveStatusParts.length > 0 ? liveStatusParts.join(' ') : t('inspectorStatusIdle')

  function renderApprovalCard(entry) {
    const isRejecting = rejectingApprovalId === entry.id
    return <div key={entry.id} className="omx-approval-card">
      <div className="omx-task-meta">
        {entry.toolName && <span className="omx-bot-caption">{entry.toolName}</span>}
        {entry.taskTitle && <span className="omx-task-name">{entry.taskTitle}</span>}
      </div>
      <p className="omx-task-desc">{resolveApprovalReason(entry, activeLang)}</p>
      <div className="omx-task-actions">
        <Button
          size="xs"
          variant="primary"
          disabled={readOnly || entry.answerable === false || taskBusyKey !== undefined || !botsClient?.resolveApproval}
          loading={taskBusyKey === `approve:${entry.id}`}
          onClick={() => void runTaskAction(`approve:${entry.id}`, () => botsClient.resolveApproval(entry.id, 'allowed-once'))}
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
          disabled={readOnly || entry.answerable === false || taskBusyKey !== undefined || !botsClient?.resolveApproval}
          onClick={() => setRejectingApprovalId(prev => (prev === entry.id ? null : entry.id))}
        >
          {t('reject')}
        </Button>
      </div>
      {isRejecting && (
        <ApprovalRejectEditor
          t={t}
          disabled={readOnly || entry.answerable === false}
          loading={taskBusyKey === `reject:${entry.id}`}
          onCancel={() => {
            setRejectingApprovalId(null)
            rejectTriggerRefs.current.get(entry.id)?.focus?.()
          }}
          onConfirm={reason => void runTaskAction(`reject:${entry.id}`, async () => {
            await botsClient.resolveApproval(entry.id, 'rejected', reason ? { reason } : undefined)
            if (mountedRef.current) setRejectingApprovalId(null)
          })}
        />
      )}
    </div>
  }

  function renderPausedCard(work) {
    return <div key={work.id} className="omx-pause-card" role="group" aria-label={t(pauseReasonLabelKey(work.reason))}>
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
          disabled={readOnly || taskBusyKey !== undefined || !botsClient?.resumeWork}
          loading={taskBusyKey === `resume:${work.id}`}
          onClick={() => void runTaskAction(`resume:${work.id}`, () => botsClient.resumeWork(work.id, { resumeChain: true }))}
        >
          {t('resumeWork')}
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={readOnly || taskBusyKey !== undefined || !botsClient?.cancelWork}
          loading={taskBusyKey === `cancel:${work.id}`}
          onClick={() => void runTaskAction(`cancel:${work.id}`, () => botsClient.cancelWork(work.id, {}))}
        >
          {t('cancelWork')}
        </Button>
      </div>
    </div>
  }

  return <div className="omx-bot-inspector">
    <PanelStickyHeader key={scopeKey} className="omx-bot-inspector-sticky">
      <div className="omx-bot-inspector-header">
        <div className="omx-bot-inspector-identity">
          <Button
            size="sm"
            variant="ghost"
            staticScale
            className="omx-bot-header-avatar-btn"
            aria-label={t('avatarRandom')}
            title={t('avatarRandom')}
            disabled={busy || readOnly}
            onClick={() => {
              void submit({ action: 'updateBot', botId: bot.id, avatar: { shape: encodeAvatarShape(randomAvatarDna()) } })
            }}
          >
            <BotAvatar bot={bot} size={36} state={liveDotState} />
            <span className="omx-bot-header-status-dot" data-state={liveDotState} aria-hidden="true" />
          </Button>
          <div className="omx-bot-inspector-title-wrap">
            <div className="omx-bot-inspector-title-row">
              <h2>{task?.title ?? bot.name}</h2>
              {isMain && <Badge variant="brand" size="sm">{t('mainBotBadge')}</Badge>}
              {isPrivate && <Badge variant="warning" size="sm" icon={<IconShieldOutlineRegular size={11} />}>{t('privacyBadge')}</Badge>}
              {taskState && <Badge
                variant={taskState === 'done' ? 'success' : (taskState === 'waitingApproval' ? 'warning' : 'default')}
                size="sm"
              >{t(taskState)}</Badge>}
            </div>
            <div className="omx-bot-inspector-subtitle-row">
              {bot.role && <span className="omx-bot-inspector-role">{bot.role}</span>}
              <span className="omx-bot-inspector-status" data-state={liveDotState}>{liveStatusText}</span>
            </div>
          </div>
        </div>
        <div className="omx-bot-section-actions">
          <IconButton
            size="xs"
            variant="ghost"
            aria-label={t('editBot')}
            title={t('editBot')}
            disabled={busy || readOnly}
            onClick={() => setEditing(true)}
          >
            <IconEditOutline16 size={14} />
          </IconButton>
          <IconButton
            size="xs"
            variant="ghost"
            className="omx-bot-header-delete-btn"
            aria-label={t('deleteBot')}
            title={deleteBlocked ? t('deleteMainBlocked') : t('deleteBot')}
            disabled={busy || readOnly || deleteBlocked}
            onClick={() => setDeleting(true)}
          >
            <IconTrashOutline16 size={14} />
          </IconButton>
        </div>
      </div>

      <div className="omx-bot-tabs-wrap">
        <Tabs
          className="omx-bot-tabs"
          size="sm"
          variant="underline"
          items={tabItems}
          activeId={effectiveTab}
          onChange={setActiveTab}
        />
      </div>
    </PanelStickyHeader>

    <CommandError t={t} code={error} dismiss={dismissError} />

    {effectiveTab === 'overview' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('tabOverview')}>
      {task && <div className="omx-bot-card">
        {current && !TERMINAL_TASK_STATUSES.has(task.status) && <div className="omx-bot-inspector-actions">
          <Button size="sm" disabled={!canChangeTask || busy || readOnly} onClick={() => changeTask('nextPart')}>{t('nextPart')}</Button>
          <Button size="sm" variant="outline" disabled={!canChangeTask || busy || readOnly} onClick={() => changeTask('finishTask')}>{t('finish')}</Button>
        </div>}
        {closeGuard && current && !TERMINAL_TASK_STATUSES.has(task.status) && (
          <div className="omx-close-guard-card" role="alert">
            <div className="omx-task-meta">
              <Badge size="sm" variant="warning">{t('finish')}</Badge>
              <span className="omx-task-name">{t('closeGuardTitle')}</span>
            </div>
            {Array.isArray(closeGuard.openCalls) && closeGuard.openCalls.length > 0 && (
              <div className="omx-close-guard-group">
                <span className="omx-bot-field-label">{t('closeGuardOpenCalls')}</span>
                {closeGuard.openCalls.map(call => {
                  const targetSid = workById.get(call.childWorkId)?.sessionId ?? botById.get(call.targetBotId)?.sessionId
                  return (
                    <div key={call.callId ?? call.childWorkId} className="omx-close-guard-row">
                      <span className="omx-task-desc">{call.summary || botNameById.get(call.targetBotId) || call.childWorkId}</span>
                      {targetSid && (
                        <Button size="xs" variant="ghost" onClick={() => openSession(targetSid, { details: true, from: sessionId })}>
                          {t('openTaskSession')}
                        </Button>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
            {Array.isArray(closeGuard.openWaits) && closeGuard.openWaits.length > 0 && (
              <div className="omx-close-guard-group">
                <span className="omx-bot-field-label">{t('closeGuardOpenWaits')}</span>
                {closeGuard.openWaits.map(wait => {
                  const rawTarget = String(wait.targetWorkId ?? wait.targetId ?? '')
                  const fgBotId = rawTarget.startsWith('foreground:')
                    ? rawTarget.slice('foreground:'.length)
                    : (rawTarget.startsWith('fg:') ? rawTarget.slice('fg:'.length) : undefined)
                  const targetSid = workById.get(rawTarget)?.sessionId ?? (fgBotId ? botById.get(fgBotId)?.sessionId : undefined)
                  return (
                    <div key={wait.waitId} className="omx-close-guard-row">
                      <span className="omx-task-desc">{wait.targetWorkId || wait.targetId || wait.kind}</span>
                      {targetSid && (
                        <Button size="xs" variant="ghost" onClick={() => openSession(targetSid, { details: true, from: sessionId })}>
                          {t('openTaskSession')}
                        </Button>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
            {Array.isArray(closeGuard.pendingApprovals) && closeGuard.pendingApprovals.length > 0 && (
              <div className="omx-close-guard-group">
                <span className="omx-bot-field-label">{t('closeGuardPendingApprovals')}</span>
                {closeGuard.pendingApprovals.map(appr => {
                  const apprSid = (snapshot.approvals ?? []).find(a => a.id === appr.id)?.sessionId
                  return (
                    <div key={appr.id} className="omx-close-guard-row">
                      <span className="omx-task-desc">{[appr.toolName, appr.summary].filter(Boolean).join(': ')}</span>
                      {apprSid && (
                        <Button size="xs" variant="ghost" onClick={() => openSession(apprSid, { details: true, from: sessionId })}>
                          {t('openTaskSession')}
                        </Button>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
            {Array.isArray(closeGuard.activeChildTasks) && closeGuard.activeChildTasks.length > 0 && (
              <div className="omx-close-guard-group">
                <span className="omx-bot-field-label">{t('closeGuardChildTasks')}</span>
                {closeGuard.activeChildTasks.map(child => {
                  const childSid = (bot.tasks ?? []).find(item => item.id === child.id)?.sessionId
                  return (
                    <div key={child.id} className="omx-close-guard-row">
                      <span className="omx-task-desc">{child.title || child.id}</span>
                      {childSid && (
                        <Button size="xs" variant="ghost" onClick={() => openSession(childSid, { details: true, from: sessionId })}>
                          {t('openTaskSession')}
                        </Button>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
            <div className="omx-task-actions">
              <Button size="xs" variant="outline" disabled={busy} onClick={() => setCloseGuard(null)}>
                {t('closeGuardKeepWaiting')}
              </Button>
              <Button size="xs" variant="danger" disabled={busy || readOnly} loading={busy} onClick={() => changeTask('finishTask', { force: true })}>
                {t('forceFinishTask')}
              </Button>
            </div>
          </div>
        )}
        <SessionRow
          sessionId={bot.sessionId}
          openSession={id => openSession(id, { details: true, from: sessionId })}
          icon={PART_ICON}
          label={t('main')}
          t={t}
        />
      </div>}

      {needsYouTotal > 0 && (
        <PanelSection
          title={t('inspectorNeedsYou')}
          count={needsYouTotal}
          collapsible={false}
          className="omx-inspector-needs-you"
        >
          {taskActionError && <p className="omx-task-error" role="alert">{t(errorKey(taskActionError))}</p>}
          {botApprovals.map(renderApprovalCard)}
          {visibleNonApprovalUrgent.map(entry => {
            if (entry.kind === 'paused') return renderPausedCard(entry.item)
            const wait = entry.item
            const targetLabel = wait.name ?? wait.to ?? wait.room ?? wait.id
            const summary = wait.kind === 'approval'
              ? t('waitingApprovalItem', { reason: wait.title || targetLabel })
              : t('waitingWorkItem', { target: targetLabel })
            const dur = formatWaitingDuration(wait.since, t)
            return <PanelCompactRow
              key={entry.id}
              title={summary}
              subtitle={[wait.ref ? `#${wait.ref}` : '', dur].filter(Boolean).join(' ')}
              onOpen={wait.sessionId && wait.sessionId !== sessionId
                ? () => openSession(wait.sessionId, { details: true, from: sessionId })
                : undefined}
              actions={wait.sessionId && wait.sessionId !== sessionId ? (
                <Button size="xs" variant="ghost" onClick={() => openSession(wait.sessionId, { details: true, from: sessionId })}>
                  {t('openTaskSession')}
                </Button>
              ) : undefined}
            />
          })}
          {nonApprovalUrgent.length > OVERVIEW_FOLD_LIMIT && (
            <div className="omx-panel-fold-bar">
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setShowAllNeedsYou(prev => !prev)}
              >
                {showAllNeedsYou ? t('panelShowLess') : t('panelShowMore', { count: hiddenNeedsYouCount })}
              </Button>
            </div>
          )}
        </PanelSection>
      )}

      {runningItems.length > 0 && (
        <PanelSection
          key={`${scopeKey}:running`}
          title={t('inspectorRunningNow')}
          count={runningItems.length}
          collapsible
          defaultOpen
          className="omx-inspector-running"
        >
          {visibleRunningItems.map(entry => {
            if (entry.kind === 'task') {
              const item = entry.item
              const askKey = askStateLabelKey(item.askState)
              return <PanelCompactRow
                key={entry.id}
                className="omx-inspector-running-row"
                active={item.sessionId === sessionId}
                icon={<IconChecklistOutlineRegular size={14} />}
                title={item.title}
                meta={<>
                  <Badge size="sm" variant={taskStatusBadgeVariant(item.status)}>{t(taskStatusLabelKey(item.status))}</Badge>
                  {askKey && <Badge size="sm" variant={item.askState === 'answered-delivered' ? 'brand' : 'warning'}>{t(askKey)}</Badge>}
                </>}
                subtitle={t(originLabelKey(item.origin))}
                extra={<WorkerLiveMeta t={t} item={item} />}
                onOpen={item.sessionId ? () => openSession(item.sessionId, { details: true, from: sessionId }) : undefined}
                actions={botsClient?.stopTask ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    leadingIcon={<IconStopFillRegular size={11} />}
                    disabled={readOnly || taskBusyKey !== undefined}
                    loading={taskBusyKey === `stop:${item.id}`}
                    onClick={() => void runTaskAction(`stop:${item.id}`, () => botsClient.stopTask(item.id, {}))}
                  >
                    {t('stopTask')}
                  </Button>
                ) : undefined}
              />
            }
            const work = entry.item
            const route = [botNameById.get(work.fromBotId) ?? work.fromBotId, botNameById.get(work.toBotId) ?? work.toBotId].filter(Boolean).join(' → ')
            const askKey = askStateLabelKey(work.askState)
            return <PanelCompactRow
              key={entry.id}
              className="omx-inspector-running-row"
              title={route || work.title || work.workId}
              meta={<>
                {work.ref && <Badge size="sm" variant="neutral">{`#${work.ref}`}</Badge>}
                <Badge size="sm" variant="default">{t(workStatusLabelKey(work.status))}</Badge>
                {askKey && <Badge size="sm" variant={work.askState === 'answered-delivered' ? 'brand' : 'warning'}>{t(askKey)}</Badge>}
              </>}
              extra={<WorkerLiveMeta t={t} item={work} />}
              onOpen={work.sessionId ? () => openSession(work.sessionId, { details: true, from: sessionId }) : undefined}
              actions={botsClient?.cancelWork ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={readOnly || taskBusyKey !== undefined}
                  loading={taskBusyKey === `cancel:${work.workId}`}
                  onClick={() => void runTaskAction(`cancel:${work.workId}`, () => botsClient.cancelWork(work.workId, {}))}
                >
                  {t('cancelWork')}
                </Button>
              ) : undefined}
            />
          })}
          {runningItems.length > OVERVIEW_FOLD_LIMIT && (
            <div className="omx-panel-fold-bar">
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setShowAllRunning(prev => !prev)}
              >
                {showAllRunning ? t('panelShowLess') : t('panelShowMore', { count: hiddenRunningCount })}
              </Button>
            </div>
          )}
        </PanelSection>
      )}

      <InsetGroup
        title={t('inspectorProfileGroup')}
        action={!soulEditing && (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy || readOnly}
            onClick={() => {
              setSoulDraft(bot.instructions ?? '')
              setSoulEditing(true)
            }}
          >
            {t('soulEdit')}
          </Button>
        )}
      >
        <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
          <span className="omx-bot-field-label">{t('instructions')}</span>
          {soulEditing ? (
            <>
              <div className="omx-bot-field">
                <textarea
                  aria-label={t('instructions')}
                  value={soulDraft}
                  maxLength={32000}
                  placeholder={t('instructionsPlaceholder')}
                  disabled={busy || readOnly}
                  onChange={event => setSoulDraft(event.target.value)}
                />
              </div>
              <div className="omx-bot-form-actions">
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setSoulEditing(false)
                    setSoulDraft(bot.instructions ?? '')
                  }}
                >
                  {t('cancel')}
                </Button>
                <Button
                  size="xs"
                  variant="primary"
                  disabled={busy || readOnly}
                  loading={busy}
                  onClick={() => {
                    const targetScope = scopeKey
                    void submit(
                      { action: 'updateBot', botId: bot.id, instructions: soulDraft.trim() || null },
                      () => {
                        if (mountedRef.current && scopeKeyRef.current === targetScope) {
                          setSoulEditing(false)
                        }
                      },
                    )
                  }}
                >
                  {t('save')}
                </Button>
              </div>
            </>
          ) : (
            <p className="omx-bot-instructions">{bot.instructions || t('noInstructions')}</p>
          )}
        </div>
        <div className="omx-inset-row" data-inset-row="true">
          <dl className="omx-bot-kv-list">
            <div className="omx-bot-kv-row">
              <dt>{t('workspace')}</dt>
              <dd>{bot.workDir || bot.workspaceId || t('none')}</dd>
            </div>
            {(isPrivate || hasExtraDirs) && (
              <div className="omx-bot-kv-row">
                <dt>{t('extraDirs')}</dt>
                <dd>{isPrivate ? t('privacyExtraDirsNone') : bot.extraDirs.join(', ')}</dd>
              </div>
            )}
          </dl>
        </div>
      </InsetGroup>

      <div className="omx-bot-inspector-actions">
        <Button size="sm" variant="primary" disabled={busy || readOnly} onClick={() => setNewTask(true)}>{t('createTask')}</Button>
      </div>
    </div>}

    {effectiveTab === 'tasks' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('tabTasks')}>
      <div className="omx-bot-inspector-actions">
        <Button size="sm" variant="primary" disabled={busy || readOnly} onClick={() => setNewTask(true)}>{t('createTask')}</Button>
        {isForegroundRunning && botsClient?.fgHandoff && <Button
          size="sm"
          variant="outline"
          disabled={readOnly || taskBusyKey !== undefined}
          loading={taskBusyKey === 'fg-handoff'}
          onClick={async () => {
            const callScopeKey = scopeKeyRef.current
            const callVersion = scopeVersionRef.current
            const res = await runTaskAction('fg-handoff', () => botsClient.fgHandoff({
              botId: bot.id,
              expectedSessionId: sessionId,
            }))
            if (
              res?.sessionId
              && mountedRef.current
              && scopeKeyRef.current === callScopeKey
              && scopeVersionRef.current === callVersion
            ) {
              openSession(res.sessionId, { details: true, from: sessionId })
            }
          }}
        >
          {t('moveToBackground')}
        </Button>}
      </div>

      {readOnly && <p className="omx-bot-caption">{t('readOnlyWindowHint')}</p>}
      {taskActionError && <p className="omx-task-error" role="alert">{t(errorKey(taskActionError))}</p>}

      {botApprovals.length > 0 && <PanelSection title={t('pendingApprovals')} count={botApprovals.length} collapsible={false}>
        {botApprovals.map(renderApprovalCard)}
      </PanelSection>}

      {botPaused.length > 0 && <PanelSection key={`${scopeKey}:paused`} title={t('pausedWorks')} count={botPaused.length} collapsible defaultOpen>
        {botPaused.map(renderPausedCard)}
      </PanelSection>}

      {(botWorks.length > 0 || waitingWaits.length > 0) && <PanelSection key={`${scopeKey}:delegations`} title={t('delegations')} count={botWorks.length + waitingWaits.length} collapsible defaultOpen>
        {waitingWaits.length > 0 && (
          <div className="omx-waiting-detail-list">
            {waitingWaits.map(wait => {
              const targetLabel = wait.name ?? wait.to ?? wait.room ?? wait.id
              const summary = wait.kind === 'approval'
                ? t('waitingApprovalItem', { reason: wait.title || targetLabel })
                : t('waitingWorkItem', { target: targetLabel })
              const dur = formatWaitingDuration(wait.since, t)
              return (
                <div key={wait.id} className="omx-close-guard-row">
                  <span className="omx-bot-caption">
                    {[summary, wait.ref ? `#${wait.ref}` : '', dur].filter(Boolean).join(' ')}
                  </span>
                  {wait.sessionId && wait.sessionId !== sessionId && (
                    <Button size="xs" variant="ghost" onClick={() => openSession(wait.sessionId, { details: true, from: sessionId })}>
                      {t('openTaskSession')}
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
        )}
        {botWorks.map(work => {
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
                disabled={readOnly || taskBusyKey !== undefined || !botsClient?.cancelWork}
                loading={taskBusyKey === `cancel:${work.workId}`}
                onClick={() => void runTaskAction(`cancel:${work.workId}`, () => botsClient.cancelWork(work.workId, {}))}
              >
                {t('cancelWork')}
              </Button>
            </div>
          </div>
        })}
      </PanelSection>}

      {botStoppedWorks.length > 0 && <PanelSection key={`${scopeKey}:stopped`} title={t('recentStoppedDelegations')} count={botStoppedWorks.length} collapsible defaultOpen={botStoppedWorks.length <= OVERVIEW_FOLD_LIMIT}>
        {botStoppedWorks.map(work => {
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
      </PanelSection>}

      {activeBotTasks.length > 0 && <PanelSection key={`${scopeKey}:active`} title={t('activeTasks')} count={activeBotTasks.length} collapsible defaultOpen>
        {activeBotTasks.map(item => {
          const askKey = askStateLabelKey(item.askState)
          return <div key={item.id} className="omx-task-card">
            <SessionRow
              sessionId={item.sessionId}
              openSession={id => openSession(id, { details: true, from: sessionId })}
              selected={sessionId}
              icon={IconChecklistOutlineRegular}
              label={item.title}
              state={taskStatus(item, statuses?.get?.(item.sessionId))}
              t={t}
            />
            <div className="omx-task-meta">
              <Badge size="sm" variant={taskStatusBadgeVariant(item.status)}>{t(taskStatusLabelKey(item.status))}</Badge>
              <span className="omx-bot-caption">{t(originLabelKey(item.origin))}</span>
              {askKey && <Badge size="sm" variant={item.askState === 'answered-delivered' ? 'brand' : 'warning'}>{t(askKey)}</Badge>}
            </div>
            <WorkerLiveMeta t={t} item={item} />
            <div className="omx-task-actions">
              {botsClient?.readTaskReport && <Button size="xs" variant="outline" onClick={() => setReportTask(item)}>
                {t('viewReport')}
              </Button>}
              {botsClient?.stopTask && <Button
                size="xs"
                variant="outline"
                leadingIcon={<IconStopFillRegular size={11} />}
                disabled={readOnly || taskBusyKey !== undefined}
                loading={taskBusyKey === `stop:${item.id}`}
                onClick={() => void runTaskAction(`stop:${item.id}`, () => botsClient.stopTask(item.id, {}))}
              >
                {t('stopTask')}
              </Button>}
            </div>
          </div>
        })}
      </PanelSection>}

      {completedBotTasks.length > 0 && <PanelSection key={`${scopeKey}:completed`} title={t('completedTasks')} count={completedBotTasks.length} collapsible defaultOpen={completedBotTasks.length <= OVERVIEW_FOLD_LIMIT}>
        {completedBotTasks.map(item => {
          const causeKey = cancelCauseLabelKey(item.cancelCause)
          return <div key={item.id} className="omx-task-card">
            <SessionRow
              sessionId={item.sessionId}
              openSession={id => openSession(id, { details: true, from: sessionId })}
              selected={sessionId}
              icon={IconChecklistOutlineRegular}
              label={item.title}
              state={taskStatus(item, statuses?.get?.(item.sessionId))}
              t={t}
            />
            <div className="omx-task-meta">
              <Badge size="sm" variant={taskStatusBadgeVariant(item.status)}>{t(taskStatusLabelKey(item.status))}</Badge>
              <span className="omx-bot-caption">{t(originLabelKey(item.origin))}</span>
              {causeKey && <span className="omx-bot-caption">{t(causeKey)}</span>}
            </div>
            <div className="omx-task-actions">
              {botsClient?.readTaskReport && <Button size="xs" variant="outline" onClick={() => setReportTask(item)}>
                {t('viewReport')}
              </Button>}
            </div>
          </div>
        })}
      </PanelSection>}

      {visibleTasks.length === 0 && botWorks.length === 0 && botStoppedWorks.length === 0 && botPaused.length === 0 && botApprovals.length === 0 && (
        <EmptyState compact icon={<IconChecklistOutlineRegular size={20} />} title={t('noTasks')} />
      )}
    </div>}

    {effectiveTab === 'memory' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('tabMemory')}>
      <MemoryPanel
        owner={{ botId: bot.id, name: bot.name }}
        botsClient={botsClient}
        readOnly={readOnly}
        prefs={snapshot.prefs}
        t={t}
      />
    </div>}

    {hasSegmentsTab && effectiveTab === 'segments' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('tabSegments')}>
      <InsetGroup title={t('tabSegments')}>
        <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
          {partIds.map((id, index) => (
            <SessionRow
              key={id}
              sessionId={id}
              selected={sessionId}
              openSession={target => openSession(target, { details: true, from: sessionId })}
              icon={PART_ICON}
              label={t('part', { number: index + 1 })}
              t={t}
            />
          ))}
        </div>
      </InsetGroup>
    </div>}

    {effectiveTab === 'settings' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('tabSettings')}>
      {readOnly && <p className="omx-bot-caption">{t('readOnlyWindowHint')}</p>}
      {(() => {
        const applyModelChange = next => {
          const callVersion = scopeVersionRef.current
          setPendingModel(next)
          setStagedModelSwitch(null)
          const nextIsLocal = engineFamilyOf(next, catalogs.models) === 'local'
          const nextMeta = next ? (catalogs.models ?? []).find(item => item.ref === next) : undefined
          const allowedEfforts = nextMeta?.reasoning?.efforts
          const effortUnsupported = Boolean(
            nextIsLocal && (!Array.isArray(allowedEfforts) || allowedEfforts.length === 0)
              ? bot.effort
              : (bot.effort && Array.isArray(allowedEfforts) && allowedEfforts.length > 0 && !allowedEfforts.some(e => e.id === bot.effort)),
          )
          void submit({
            action: 'updateBot',
            botId: bot.id,
            model: next || null,
            ...(!next || effortUnsupported ? { effort: null } : {}),
          }, result => {
            if (mountedRef.current && scopeVersionRef.current === callVersion) setPendingModel(undefined)
            const nextSessionId = result?.bot?.sessionId
            if (nextSessionId && nextSessionId !== sessionId) {
              openSession(nextSessionId, { details: true, from: sessionId })
            }
          }).finally(() => {
            if (mountedRef.current && scopeVersionRef.current === callVersion) setPendingModel(undefined)
          })
        }

        const commitInlineName = () => {
          if (skipBlurCommitRef.current === 'name') {
            skipBlurCommitRef.current = null
            return
          }
          if (busy || readOnly) return
          const trimmed = nameDraft.trim()
          if (!trimmed) {
            setNameDraft(bot.name ?? '')
            return
          }
          if (trimmed !== (bot.name ?? '')) {
            void submit({ action: 'updateBot', botId: bot.id, name: trimmed })
          }
        }

        const commitInlineRole = () => {
          if (skipBlurCommitRef.current === 'role') {
            skipBlurCommitRef.current = null
            return
          }
          if (busy || readOnly) return
          const trimmed = roleDraft.trim()
          if (trimmed !== (bot.role ?? '')) {
            void submit({ action: 'updateBot', botId: bot.id, role: trimmed })
          }
        }

        const commitInlineWorkDir = () => {
          if (skipBlurCommitRef.current === 'workDir') {
            skipBlurCommitRef.current = null
            return
          }
          if (busy || readOnly) return
          const trimmed = workDirDraft.trim()
          if (isPrivate && !trimmed) {
            setWorkDirDraft(bot.workDir ?? '')
            return
          }
          if (trimmed !== (bot.workDir ?? '')) {
            void submit({ action: 'updateBot', botId: bot.id, workDir: trimmed || null })
          }
        }

        const currentExtraDirs = Array.isArray(bot.extraDirs) ? bot.extraDirs : []
        const extraDirsDisabled = busy || readOnly || isPrivate || isLocalModel

        const addExtraDirValue = (rawPath, baseDirs = extraDirsRef.current) => {
          if (extraDirsDisabled) return
          const clean = String(rawPath ?? '').trim()
          const latest = Array.isArray(baseDirs) ? baseDirs : []
          if (!clean || latest.includes(clean) || latest.length >= MAX_EXTRA_DIRS) return
          const nextDirs = [...latest, clean]
          extraDirsRef.current = nextDirs
          setExtraDirInput('')
          void submit({ action: 'updateBot', botId: bot.id, extraDirs: nextDirs })
        }

        const currentSkillDirs = Array.isArray(bot.skillDirs) ? bot.skillDirs : []
        const skillDirsDisabled = busy || readOnly
        const canScanSkills = typeof botsClient?.readSkills === 'function'

        const addSkillDirValue = (rawPath, baseDirs = skillDirsRef.current) => {
          if (skillDirsDisabled) return
          const clean = String(rawPath ?? '').trim()
          const latest = Array.isArray(baseDirs) ? baseDirs : []
          if (!clean || latest.includes(clean) || latest.length >= MAX_EXTRA_DIRS) return
          const nextDirs = [...latest, clean]
          skillDirsRef.current = nextDirs
          setSkillDirInput('')
          void submit({ action: 'updateBot', botId: bot.id, skillDirs: nextDirs })
        }

        const envProfileOptions = [
          { value: '', label: t('envProfileNone') },
          ...(Array.isArray(envProfiles) ? envProfiles : []).map(item => ({ value: item.id, label: `${item.name} (${item.id})` })),
        ]
        if (bot.envProfileId && !envProfileOptions.some(item => item.value === bot.envProfileId)) {
          envProfileOptions.push({ value: bot.envProfileId, label: bot.envProfileId })
        }
        const boundEnvProfile = (Array.isArray(envProfiles) ? envProfiles : []).find(item => item.id === bot.envProfileId)
        const canCheckEnv = Boolean(bot.envProfileId && typeof botsClient?.checkEnvProfile === 'function')
        const runEnvCheck = () => {
          if (!canCheckEnv || envCheckBusy) return
          const targetScopeKey = scopeKeyRef.current
          const targetScopeVersion = scopeVersionRef.current
          const checkSeq = ++envCheckSeqRef.current
          setEnvCheckBusy(true)
          setEnvCheckError('')
          void Promise.resolve(botsClient.checkEnvProfile(bot.envProfileId))
            .catch(err => {
              if (
                !mountedRef.current
                || scopeKeyRef.current !== targetScopeKey
                || scopeVersionRef.current !== targetScopeVersion
                || envCheckSeqRef.current !== checkSeq
              ) return
              setEnvCheckError(t(errorKey(err?.code ?? 'internal')))
            })
            .finally(() => {
              if (
                !mountedRef.current
                || scopeKeyRef.current !== targetScopeKey
                || scopeVersionRef.current !== targetScopeVersion
                || envCheckSeqRef.current !== checkSeq
              ) return
              setEnvCheckBusy(false)
            })
        }

        const runSkillScan = () => {
          if (!canScanSkills || skillScanState.status === 'loading') return
          const targetScopeKey = scopeKeyRef.current
          const targetScopeVersion = scopeVersionRef.current
          setSkillScanState(prev => ({ ...prev, status: 'loading', error: '' }))
          void Promise.resolve(botsClient.readSkills({ botId: bot.id }))
            .then(result => {
              if (!mountedRef.current || scopeKeyRef.current !== targetScopeKey || scopeVersionRef.current !== targetScopeVersion) return
              setSkillScanState({
                status: 'ready',
                skills: Array.isArray(result?.skills) ? result.skills : [],
                warnings: Array.isArray(result?.warnings) ? result.warnings : [],
                error: '',
              })
            })
            .catch(err => {
              if (!mountedRef.current || scopeKeyRef.current !== targetScopeKey || scopeVersionRef.current !== targetScopeVersion) return
              setSkillScanState({
                status: 'error',
                skills: [],
                warnings: [],
                error: String(err?.message ?? err?.code ?? 'error'),
              })
            })
        }

        return (
          <>
            <InsetGroup title={t('settingsGroupIdentity')}>
              <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
                <div className="omx-inspector-inline-grid">
                  <InputField
                    label={t('name')}
                    placeholder={t('namePlaceholder')}
                    maxLength={BOT_NAME_MAX}
                    value={nameDraft}
                    disabled={busy || readOnly}
                    onChange={event => setNameDraft(event.target.value)}
                    onBlur={commitInlineName}
                    onKeyDown={event => {
                      if (isImeComposing(event)) return
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        commitInlineName()
                      } else if (event.key === 'Escape') {
                        event.preventDefault()
                        event.stopPropagation()
                        skipBlurCommitRef.current = 'name'
                        setNameDraft(bot.name ?? '')
                        event.currentTarget?.blur?.()
                      }
                    }}
                  />
                  <InputField
                    label={t('role')}
                    placeholder={t('rolePlaceholder')}
                    maxLength={BOT_ROLE_MAX}
                    value={roleDraft}
                    disabled={busy || readOnly}
                    onChange={event => setRoleDraft(event.target.value)}
                    onBlur={commitInlineRole}
                    onKeyDown={event => {
                      if (isImeComposing(event)) return
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        commitInlineRole()
                      } else if (event.key === 'Escape') {
                        event.preventDefault()
                        event.stopPropagation()
                        skipBlurCommitRef.current = 'role'
                        setRoleDraft(bot.role ?? '')
                        event.currentTarget?.blur?.()
                      }
                    }}
                  />
                </div>
              </div>
              <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
                <div className="omx-bot-field">
                  <span className="omx-bot-field-label">{t('avatar')}</span>
                  <div className="omx-avatar-picker-head">
                    <BotAvatar bot={bot} size={40} className="omx-avatar-preview" label={t('avatar')} state={liveDotState} interactive />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || readOnly}
                      onClick={() => {
                        void submit({ action: 'updateBot', botId: bot.id, avatar: { shape: encodeAvatarShape(randomAvatarDna()) } })
                      }}
                    >{t('avatarRandom')}</Button>
                  </div>
                </div>
              </div>
              <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
                <div className="omx-bot-field">
                  <div className="omx-bot-section-color-head">
                    <span className="omx-bot-field-label">{t('color')}</span>
                    <span className="omx-bot-section-color-value">{resolveBotColorLabel(bot.color || 'green', t)}</span>
                  </div>
                  <div className="omx-bot-swatches" role="group" aria-label={t('color')}>
                    {DEFAULT_BOT_COLORS.map(swatch => {
                      const swatchName = resolveBotColorLabel(swatch, t)
                      return (
                        <Button
                          key={swatch}
                          size="xs"
                          variant="ghost"
                          className="omx-bot-swatch"
                          data-color={swatch}
                          aria-label={t('colorLabel', { color: swatchName })}
                          title={swatchName}
                          aria-pressed={(bot.color || 'green') === swatch}
                          disabled={busy || readOnly}
                          onClick={() => {
                            void submit({ action: 'updateBot', botId: bot.id, color: swatch })
                          }}
                        />
                      )
                    })}
                  </div>
                </div>
              </div>
            </InsetGroup>

            <InsetGroup title={t('settingsGroupRuntime')}>
              <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
                <div className="omx-bot-field">
                  <span className="omx-bot-field-label">{t('model')}</span>
                  <DropdownSelect
                    aria-label={t('model')}
                    value={pendingModel !== undefined ? pendingModel : (stagedModelSwitch ? stagedModelSwitch.nextModel : (bot.model ?? ''))}
                    options={modelOptions}
                    searchable
                    searchPlaceholder={t('modelSearchPlaceholder')}
                    emptyText={t('modelEmptySearch')}
                    disabled={busy || readOnly}
                    onChange={next => {
                      if ((next || '') === (bot.model ?? '')) {
                        setStagedModelSwitch(null)
                        return
                      }
                      const currentFamily = engineFamilyOf(bot.model, catalogs.models)
                      const nextFamily = engineFamilyOf(next, catalogs.models)
                      if (currentFamily !== nextFamily) {
                        const matched = (catalogs.models ?? []).find(item => item.ref === next)
                        setStagedModelSwitch({
                          nextModel: next,
                          fromFamily: currentFamily,
                          toFamily: nextFamily,
                          nextLabel: matched?.label || matched?.name || next || t('modelDefault'),
                        })
                        return
                      }
                      applyModelChange(next)
                    }}
                  />
                  {stagedModelSwitch && (
                    <div
                      className="omx-engine-confirm-card"
                      data-staged-engine-switch="true"
                      role="region"
                      aria-label={t('engineSwitchConfirmTitle')}
                      onKeyDown={event => {
                        if (event.key === 'Escape' && !isImeComposing(event)) {
                          event.preventDefault()
                          setStagedModelSwitch(null)
                        }
                      }}
                    >
                      <div className="omx-engine-confirm-title">{t('engineSwitchConfirmTitle')}</div>
                      <p className="omx-engine-confirm-desc">
                        {stagedModelSwitch.toFamily === 'local' ? t('engineSwitchToLocalDesc') : t('engineSwitchToApiDesc')}
                      </p>
                      <div className="omx-task-actions">
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => setStagedModelSwitch(null)}
                        >
                          {t('cancel')}
                        </Button>
                        <Button
                          size="xs"
                          variant="primary"
                          disabled={busy || readOnly}
                          onClick={() => applyModelChange(stagedModelSwitch.nextModel)}
                        >
                          {t('engineSwitchConfirmAction')}
                        </Button>
                      </div>
                    </div>
                  )}
                  <div className="omx-bot-field-row-inline">
                    <span className="omx-bot-caption">
                      {`${t('m6CliTitle')}: ${isLocalModel ? (selectedModelMeta?.label || selectedModelMeta?.name || bot.model) : t('engineBuiltIn')}`}
                    </span>
                    <Button
                      size="xs"
                      variant="ghost"
                      leadingIcon={<IconSettingsOutlineRegular size={13} />}
                      onClick={() => {
                        setTeamSettingsTab('local-agents')
                        setTeamSettingsOpen(true)
                      }}
                    >
                      {t('manageLocalAgents')}
                    </Button>
                  </div>
                  {isPrivate && isLocalModel && (
                    <p className="omx-local-cli-disclosure" role="note">{t('privateLocalCliDisclosure')}</p>
                  )}
                </div>
              </div>
              {!hideEffort && (
                <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
                  <div className="omx-bot-field">
                    <span className="omx-bot-field-label">{t('effort')}</span>
                    <DropdownSelect
                      aria-label={t('effort')}
                      value={bot.effort ?? ''}
                      options={effortOptions}
                      disabled={busy || readOnly || !bot.model}
                      onChange={next => {
                        void submit({ action: 'updateBot', botId: bot.id, effort: next || null })
                      }}
                    />
                  </div>
                </div>
              )}
              <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
                <div className="omx-bot-field">
                  <span className="omx-bot-field-label">{t('agentPreset')}</span>
                  <DropdownSelect
                    aria-label={t('agentPreset')}
                    value={isLocalModel ? '' : (bot.agentPreset ?? '')}
                    options={presetOptions}
                    disabled={busy || readOnly || isLocalModel}
                    onChange={next => {
                      void submit({ action: 'updateBot', botId: bot.id, agentPreset: next || null })
                    }}
                  />
                  {isLocalModel && <span className="omx-bot-caption">{t('localCliPresetDisabledHint')}</span>}
                </div>
              </div>
              <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
                <div className="omx-bot-field">
                  <span className="omx-bot-field-label">{t('permission')}</span>
                  <PermissionPicker
                    aria-label={t('permission')}
                    value={bot.permission ?? ''}
                    permissionsCatalog={catalogs.permissions}
                    includeDefault
                    showResolvedDefault
                    disableNever={isPrivate}
                    disabled={busy || readOnly}
                    t={t}
                    onChange={next => {
                      void submit({ action: 'updateBot', botId: bot.id, permission: next || null })
                    }}
                  />
                  {isPrivate && <span className="omx-bot-caption">{t('privacyPermissionHint')}</span>}
                </div>
              </div>
            </InsetGroup>

            <InsetGroup title={t('settingsGroupWorkspace')}>
              <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
                <div className="omx-bot-field">
                  <span className="omx-bot-field-label">{t('section')}</span>
                  <DropdownSelect
                    aria-label={t('section')}
                    value={bot.sectionId ?? ''}
                    options={sectionOptions}
                    disabled={busy || readOnly}
                    onChange={next => {
                      void submit({ action: 'updateBot', botId: bot.id, sectionId: next || null })
                    }}
                  />
                </div>
              </div>
              <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
                <div className="omx-bot-dir-add">
                  <div className="omx-bot-dir-input">
                    <InputField
                      label={t('workspace')}
                      placeholder={t('workDirPlaceholder')}
                      value={workDirDraft}
                      disabled={busy || readOnly}
                      onChange={event => setWorkDirDraft(event.target.value)}
                      onBlur={commitInlineWorkDir}
                      onKeyDown={event => {
                        if (isImeComposing(event)) return
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          commitInlineWorkDir()
                        } else if (event.key === 'Escape') {
                          event.preventDefault()
                          event.stopPropagation()
                          skipBlurCommitRef.current = 'workDir'
                          setWorkDirDraft(bot.workDir ?? '')
                          event.currentTarget?.blur?.()
                        }
                      }}
                    />
                  </div>
                  {hasDesktopFilePicker() && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy || readOnly}
                      onClick={() => {
                        const targetScopeKey = scopeKeyRef.current
                        const targetBotId = bot.id
                        void requestFilePicker(
                          { kind: 'directory', multiple: false, prompt: t('workspace') },
                          async () => ({ ok: false, status: 503, body: { path: null } }),
                        ).then(res => {
                          if (!mountedRef.current || scopeKeyRef.current !== targetScopeKey) return
                          if (res?.ok && res.body?.path) {
                            setWorkDirDraft(res.body.path)
                            void submit({ action: 'updateBot', botId: targetBotId, workDir: res.body.path })
                          }
                        }).catch(err => {
                          console.debug?.('omnimux-bots: inspector file picker skipped', err?.code ?? err?.message)
                        })
                      }}
                    >
                      {t('browseFolder')}
                    </Button>
                  )}
                </div>
              </div>
              <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
                <div className="omx-bot-field">
                  <span className="omx-bot-field-label">{t('extraDirs')}</span>
                  {isPrivate ? (
                    <span className="omx-bot-caption">{t('privacyExtraDirsNone')}</span>
                  ) : (
                    <>
                      {currentExtraDirs.length > 0 && <div className="omx-bot-dir-list">
                        {currentExtraDirs.map(dir => <div key={dir} className="omx-bot-dir-chip">
                          <span className="omx-bot-dir-path" title={dir}>{dir}</span>
                          <IconButton
                            size="xs"
                            variant="ghost"
                            aria-label={t('removeDir', { path: dir })}
                            disabled={extraDirsDisabled}
                            onClick={() => {
                              const nextDirs = currentExtraDirs.filter(item => item !== dir)
                              void submit({ action: 'updateBot', botId: bot.id, extraDirs: nextDirs })
                            }}
                          >
                            <IconCloseOutline16 size={12} />
                          </IconButton>
                        </div>)}
                      </div>}
                      <div className="omx-bot-dir-add">
                        <div className="omx-bot-dir-input">
                          <InputField
                            aria-label={t('extraDirs')}
                            placeholder={t('extraDirsPlaceholder')}
                            value={extraDirInput}
                            disabled={extraDirsDisabled || currentExtraDirs.length >= MAX_EXTRA_DIRS}
                            onChange={event => setExtraDirInput(event.target.value)}
                            onKeyDown={event => {
                              if (!isImeComposing(event) && event.key === 'Enter') {
                                event.preventDefault()
                                addExtraDirValue(extraDirInput)
                              }
                            }}
                          />
                        </div>
                        {hasDesktopFilePicker() && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={extraDirsDisabled || currentExtraDirs.length >= MAX_EXTRA_DIRS}
                            onClick={() => {
                              const targetScopeKey = scopeKeyRef.current
                              const targetBotId = bot.id
                              void requestFilePicker(
                                { kind: 'directory', multiple: false, prompt: t('extraDirs') },
                                async () => ({ ok: false, status: 503, body: { path: null } }),
                              ).then(res => {
                                if (!mountedRef.current || scopeKeyRef.current !== targetScopeKey) return
                                if (res?.ok && res.body?.path && targetBotId === bot.id) addExtraDirValue(res.body.path)
                              }).catch(err => {
                                console.debug?.('omnimux-bots: inspector file picker skipped', err?.code ?? err?.message)
                              })
                            }}
                          >
                            {t('browseFolder')}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={extraDirsDisabled || !extraDirInput.trim() || currentExtraDirs.length >= MAX_EXTRA_DIRS}
                          onClick={() => addExtraDirValue(extraDirInput)}
                        >
                          {t('addDir')}
                        </Button>
                      </div>
                      {isLocalModel && <span className="omx-bot-caption">{t('localCliExtraDirsDisabledHint')}</span>}
                    </>
                  )}
                </div>
              </div>
              <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
                <div className="omx-bot-field">
                  <div className="omx-bot-skill-head">
                    <span className="omx-bot-field-label">{t('skillDirs')}</span>
                    {canScanSkills && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={skillScanState.status === 'loading'}
                        onClick={runSkillScan}
                      >
                        {skillScanState.status === 'loading' ? t('skillDirsScanning') : t('skillDirsScan')}
                      </Button>
                    )}
                  </div>
                  {isPrivate && <span className="omx-bot-caption">{t('skillDirsPrivateHint')}</span>}
                  {currentSkillDirs.length === 0 ? (
                    <span className="omx-bot-caption">{t('skillDirsEmpty')}</span>
                  ) : (
                    <div className="omx-bot-dir-list">
                      {currentSkillDirs.map(dir => (
                        <div key={dir} className="omx-bot-dir-chip">
                          <span className="omx-bot-dir-path" title={dir}>{dir}</span>
                          <IconButton
                            size="xs"
                            variant="ghost"
                            aria-label={t('skillDirsRemove', { path: dir })}
                            disabled={skillDirsDisabled}
                            onClick={() => {
                              const nextDirs = skillDirsRef.current.filter(item => item !== dir)
                              skillDirsRef.current = nextDirs
                              void submit({ action: 'updateBot', botId: bot.id, skillDirs: nextDirs })
                            }}
                          >
                            <IconCloseOutline16 size={12} />
                          </IconButton>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="omx-bot-dir-add">
                    <div className="omx-bot-dir-input">
                      <InputField
                        aria-label={t('skillDirs')}
                        placeholder={t('skillDirsPlaceholder')}
                        value={skillDirInput}
                        disabled={skillDirsDisabled || currentSkillDirs.length >= MAX_EXTRA_DIRS}
                        onChange={event => setSkillDirInput(event.target.value)}
                        onKeyDown={event => {
                          if (!isImeComposing(event) && event.key === 'Enter') {
                            event.preventDefault()
                            addSkillDirValue(skillDirInput)
                          }
                        }}
                      />
                    </div>
                    {hasDesktopFilePicker() && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={skillDirsDisabled || currentSkillDirs.length >= MAX_EXTRA_DIRS}
                        onClick={() => {
                          const targetScopeKey = scopeKeyRef.current
                          const targetBotId = bot.id
                          void requestFilePicker(
                            { kind: 'directory', multiple: false, prompt: t('skillDirs') },
                            async () => ({ ok: false, status: 503, body: { path: null } }),
                          ).then(res => {
                            if (!mountedRef.current || scopeKeyRef.current !== targetScopeKey) return
                            if (res?.ok && res.body?.path && targetBotId === bot.id) addSkillDirValue(res.body.path)
                          }).catch(err => {
                            console.debug?.('omnimux-bots: inspector skill folder picker skipped', err?.code ?? err?.message)
                          })
                        }}
                      >
                        {t('browseFolder')}
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={skillDirsDisabled || !skillDirInput.trim() || currentSkillDirs.length >= MAX_EXTRA_DIRS}
                      onClick={() => addSkillDirValue(skillDirInput)}
                    >
                      {t('skillDirsAdd')}
                    </Button>
                  </div>
                  <span className="omx-bot-caption">{t('skillDirsHint', { max: MAX_EXTRA_DIRS })}</span>
                  {skillScanState.status === 'error' && (
                    <div className="omx-bot-skill-error" role="alert">
                      {t('skillDirsScanError', { error: skillScanState.error })}
                    </div>
                  )}
                  {skillScanState.status === 'ready' && (
                    <div className="omx-bot-skill-results">
                      <span className="omx-bot-caption">
                        {skillScanState.skills.length > 0
                          ? t('skillDirsScanDone', { count: skillScanState.skills.length })
                          : t('skillDirsScanEmpty')}
                      </span>
                      {skillScanState.warnings.length > 0 && (
                        <div className="omx-bot-skill-warnings" role="status">
                          <strong>{t('skillDirsWarnings', { count: skillScanState.warnings.length })}</strong>
                          {skillScanState.warnings.map((warn, idx) => (
                            <span key={`${warn.kind}-${idx}`}>{warn.message}</span>
                          ))}
                        </div>
                      )}
                      {skillScanState.skills.length > 0 && (
                        <div className="omx-bot-dir-list">
                          {skillScanState.skills.map(skill => (
                            <div key={skill.path || skill.name} className="omx-bot-skill-item">
                              <div className="omx-bot-skill-item-head">
                                <span className="omx-bot-skill-name">{skill.name}</span>
                                <Badge size="sm" variant={skill.symlinked ? 'warning' : 'neutral'}>
                                  {skill.symlinked ? `${skill.source} / ${t('skillDirsSymlinkBadge')}` : skill.source}
                                </Badge>
                              </div>
                              <span className="omx-bot-caption">{skill.description}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
                <div className="omx-bot-field">
                  <div className="omx-bot-skill-head">
                    <span className="omx-bot-field-label">{t('envProfileField')}</span>
                    <div className="omx-task-actions">
                      {canCheckEnv && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          loading={envCheckBusy}
                          disabled={readOnly || envCheckBusy}
                          onClick={runEnvCheck}
                        >
                          {envCheckBusy ? t('envProfileChecking') : t('envProfileCheck')}
                        </Button>
                      )}
                      {botsClient && (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => {
                            setTeamSettingsTab('runtime-envs')
                            setTeamSettingsOpen(true)
                          }}
                        >
                          {t('envProfilesTab')}
                        </Button>
                      )}
                    </div>
                  </div>
                  <DropdownSelect
                    aria-label={t('envProfileField')}
                    value={bot.envProfileId ?? ''}
                    options={envProfileOptions}
                    disabled={busy || readOnly}
                    onChange={next => {
                      envCheckSeqRef.current += 1
                      setEnvCheckBusy(false)
                      setEnvCheckError('')
                      void submit({ action: 'updateBot', botId: bot.id, envProfileId: next || null })
                    }}
                  />
                  {envCheckError && <div className="omx-bot-skill-error" role="alert">{envCheckError}</div>}
                  {boundEnvProfile && <EnvProbeReadout lastCheck={boundEnvProfile.lastCheck} t={t} />}
                </div>
              </div>
            </InsetGroup>
          </>
        )
      })()}

      <InsetGroup title={t('settingsGroupTeamPrivacy')}>
        <div className="omx-bot-switch-row omx-inset-row" data-inset-row="true">
          <div className="omx-bot-switch-meta">
            <span className="omx-bot-switch-title">{t('mainBot')}</span>
            <span className="omx-bot-switch-hint">
              {isPrivate
                ? t('privacyMainDisabledHint')
                : (isMain && !hasOtherMain ? t('mainBotSoleHint') : t('mainBotHint'))}
            </span>
          </div>
          <Switch
            checked={isMain}
            label={t('mainBot')}
            disabled={busy || readOnly || isPrivate || (isMain && !hasOtherMain)}
            onChange={next => {
              void submit({ action: 'setMain', botId: bot.id, main: next })
            }}
          />
        </div>

        <div className="omx-privacy-card omx-inset-row omx-inset-row-stack" data-inset-row="true">
          <div className="omx-privacy-head">
            <span className="omx-privacy-title">
              <IconShieldOutlineRegular size={14} aria-hidden="true" />
              <span>{t('privacyTitle')}</span>
            </span>
            {isPrivate && (
              <Badge size="sm" variant="warning">{t('privacyEnabled')}</Badge>
            )}
          </div>
          <p className="omx-bot-placeholder-desc">{t('privacyBoundaryHint')}</p>
          {privacyToggleBlocker && <p className="omx-bot-caption">{privacyToggleBlocker}</p>}
          <div className="omx-bot-inspector-actions">
            <Button
              size="sm"
              variant={(pendingPrivate ?? isPrivate) ? 'outline' : 'primary'}
              disabled={busy || readOnly || Boolean(privacyToggleBlocker)}
              title={privacyToggleBlocker}
              onClick={() => {
                const callVersion = scopeVersionRef.current
                const nextPriv = !(pendingPrivate ?? isPrivate)
                setPendingPrivate(nextPriv)
                void submit({ action: 'updateBot', botId: bot.id, private: nextPriv }, result => {
                  if (mountedRef.current && scopeVersionRef.current === callVersion) setPendingPrivate(undefined)
                  const nextSessionId = result?.bot?.sessionId
                  if (nextSessionId && nextSessionId !== sessionId) {
                    openSession(nextSessionId, { details: true, from: sessionId })
                  }
                }).finally(() => {
                  if (mountedRef.current && scopeVersionRef.current === callVersion) setPendingPrivate(undefined)
                })
              }}
            >
              {t((pendingPrivate ?? isPrivate) ? 'privacyDisable' : 'privacyEnable')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              leadingIcon={<IconSettingsOutlineRegular size={14} />}
              onClick={() => {
                setTeamSettingsTab('privacy')
                setTeamSettingsOpen(true)
              }}
            >
              {privateArchives.length > 0 ? `${t('teamSettings')} (${privateArchives.length})` : t('teamSettings')}
            </Button>
          </div>
        </div>
      </InsetGroup>

      <InsetGroup title={t('settingsGroupDanger')} className="omx-inset-group-danger">
        <div className="omx-bot-danger-zone omx-inset-row" data-inset-row="true">
          <Button
            size="sm"
            variant="outline"
            disabled={busy || readOnly}
            onClick={() => { void submit({ action: 'stopBot', botId: bot.id }) }}
          >
            {t('stopBot')}
          </Button>
        </div>
      </InsetGroup>

    </div>}

    {newTask && <CreateDialog
      key={`task:${bot.id}:${sessionId ?? ''}`}
      target={{ botId: bot.id }}
      t={t}
      run={run}
      onClose={() => setNewTask(false)}
      onCreated={({ sessionId: id }) => {
        setNewTask(false)
        openSession(id, { details: true, from: sessionId })
      }}
    />}

    {editing && <BotFormModal
      key={`edit:${bot.id}`}
      open
      mode="edit"
      bot={bot}
      isMain={isMain}
      hasOtherMain={hasOtherMain}
      hasAnyBot={bots.length > 0}
      bots={bots}
      rooms={rooms}
      sections={sections}
      localAgents={localAgents}
      readCatalogs={resolvedReadCatalogs}
      readLocalAgents={botsClient?.readLocalAgents}
      refreshLocalAgents={botsClient?.refreshLocalAgents}
      readLocalAgentModels={botsClient?.readLocalAgentModels}
      run={run}
      t={t}
      onClose={() => setEditing(false)}
      onSaved={result => {
        setEditing(false)
        const nextSessionId = result?.bot?.sessionId
        if (nextSessionId && nextSessionId !== sessionId) {
          openSession(nextSessionId, { details: true, from: sessionId })
        }
      }}
    />}

    <TeamSettingsDialog
      open={teamSettingsOpen}
      initialTab={teamSettingsTab}
      onClose={() => setTeamSettingsOpen(false)}
      privateArchives={privateArchives}
      envProfiles={envProfiles}
      bots={bots}
      prefs={snapshot.prefs}
      botsClient={botsClient}
      readOnly={readOnly}
      t={t}
    />

    <DeleteBotConfirmModal
      key={`delete:${bot.id}`}
      open={deleting}
      bot={bot}
      run={run}
      t={t}
      onClose={() => setDeleting(false)}
      onDeleted={() => setDeleting(false)}
    />

    {reportTask && <TaskReportModal
      open
      task={reportTask}
      botId={bot.id}
      readTaskReport={botsClient?.readTaskReport}
      t={t}
      onClose={() => setReportTask(undefined)}
    />}
  </div>
}
