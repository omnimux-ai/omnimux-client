import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Badge, Button, Divider, DropdownSelect, EmptyState,
  IconButton, IconEditOutline16, IconTrashOutline16, Tabs,
} from 'dsh-ui-kit'
import {
  IconChecklistOutlineRegular, IconSettingsOutlineRegular, IconShieldOutlineRegular,
  IconStopFillRegular, Switch,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { DEFAULT_BOT_COLORS, EFFORT_LEVELS, PERMISSION_PRESETS } from '../protocol.js'
import { encodeAvatarShape, randomAvatarDna } from '../avatar.js'
import { BotAvatar } from './avatar-art.jsx'
import { buildModelOptions } from './model-options.js'
import {
  BotFormModal, CommandError, CreateDialog, DeleteBotConfirmModal, TaskReportModal, errorKey, useBotCommand,
} from './commands.jsx'
import { MemoryPanel } from './MemoryPanel.jsx'
import { TeamSettingsDialog } from './TeamSettingsDialog.jsx'
import {
  approvalsForChat, isActiveTask, isMainBot, isNeverPermissionPreset, ownSession,
  pausedWorksForBot, resolveApprovalReason, worksForBot,
} from './store.js'
import {
  originLabelKey, pauseReasonLabelKey, taskStatusBadgeVariant,
  taskStatusLabelKey, workStatusLabelKey,
} from './TaskHeaderBar.jsx'
import { PART_ICON, SessionRow, taskStatus } from './tree.jsx'

const TERMINAL_TASK_STATUSES = new Set(['done', 'failed', 'stopped'])

export function BotInspector({ t, useTabInfo, useBots, useSessionStatus, hooks, botsClient: botsClientProp, openSession, run, readCatalogs }) {
  const { tab } = useTabInfo()
  const sessionId = tab.navigation.params?.sessionId
  const snapshot = useBots(state => state)
  const { bots = [], mainBotIds = [], sections = [], rooms = [], privateArchives = [], waiting = {} } = snapshot
  const match = ownSession(bots, sessionId)
  const statuses = useSessionStatus(state => state)
  const status = statuses?.get?.(sessionId)
  const botsClient = botsClientProp ?? hooks?.bots

  const [activeTab, setActiveTab] = useState('overview')
  const [newTask, setNewTask] = useState(false)
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [teamSettingsOpen, setTeamSettingsOpen] = useState(false)
  const [teamSettingsTab, setTeamSettingsTab] = useState('privacy')
  const [reportTask, setReportTask] = useState()
  const [taskBusyKey, setTaskBusyKey] = useState()
  const [taskActionError, setTaskActionError] = useState()
  const [catalogs, setCatalogs] = useState({ models: [], agentPresets: [], permissions: { options: [] } })
  const [soulEditing, setSoulEditing] = useState(false)
  const [soulDraft, setSoulDraft] = useState('')
  const [pendingModel, setPendingModel] = useState()
  const [pendingPrivate, setPendingPrivate] = useState()

  const { busy, error, dismissError, submit } = useBotCommand(run)
  const botId = match?.bot?.id
  const scopeKey = `${sessionId ?? ''}:${botId ?? ''}`
  const [lastScopeKey, setLastScopeKey] = useState(scopeKey)
  const mountedRef = useRef(true)
  const scopeKeyRef = useRef(scopeKey)
  const scopeVersionRef = useRef(0)
  const taskInFlightRef = useRef(null)

  if (scopeKeyRef.current !== scopeKey) {
    scopeKeyRef.current = scopeKey
    scopeVersionRef.current += 1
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
    setSoulEditing(false)
    setSoulDraft('')
    setPendingModel(undefined)
    setPendingPrivate(undefined)
  }

  useEffect(() => {
    if (activeTab !== 'settings' || typeof readCatalogs !== 'function') return
    let cancelled = false
    readCatalogs({ fresh: true, fit: true }).then(data => {
      if (!cancelled && data) setCatalogs(data)
    }).catch(err => {
      if (!cancelled) console.debug?.('omnimux-bots: inspector catalog load skipped', err?.code ?? err?.message)
    })
    return () => { cancelled = true }
  }, [activeTab, readCatalogs])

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

  const permissionOptions = useMemo(() => {
    const raw = catalogs.permissions?.options?.length
      ? catalogs.permissions.options
      : PERMISSION_PRESETS.map(value => ({ value, name: value }))
    const opts = [{ value: '', label: t('permissionDefault') }]
    const seen = new Set([''])
    const isBotPrivate = match?.bot?.private === true
    for (const item of raw) {
      if (!item?.value || seen.has(item.value)) continue
      seen.add(item.value)
      opts.push({
        value: item.value,
        label: item.name || item.value,
        disabled: isBotPrivate && isNeverPermissionPreset(item),
      })
    }
    if (match?.bot?.permission && !seen.has(match.bot.permission)) {
      opts.push({
        value: match.bot.permission,
        label: match.bot.permission,
        disabled: isBotPrivate && isNeverPermissionPreset(match.bot.permission),
      })
    }
    return opts
  }, [catalogs.permissions, match?.bot?.permission, match?.bot?.private, t])

  const sectionOptions = useMemo(() => [
    { value: '', label: t('sectionNone') },
    ...[...sections].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(sec => ({
      value: sec.id,
      label: sec.name,
    })),
  ], [sections, t])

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
  const visibleTasks = (bot.tasks ?? []).filter(item => item.sessionId)
  const activeBotTasks = visibleTasks.filter(isActiveTask)
  const completedBotTasks = visibleTasks.filter(item => !isActiveTask(item))
  const botWorks = worksForBot(snapshot, bot.id)
  const botPaused = pausedWorksForBot(snapshot, bot.id)
  const botApprovals = approvalsForChat(snapshot, sessionId, bot.id, task)
  const waitingEntry = waiting?.[bot.id]
  const readOnly = snapshot.readOnly === true
  const botNameById = new Map(bots.map(b => [b.id, b.name]))
  const activeLang = typeof document !== 'undefined' ? document.documentElement?.lang : ''
  const isForegroundRunning = Boolean(current && !task && status?.running)
  const partIds = [...(thread.segments ?? []).map(part => part.sessionId), thread.sessionId]
  const sectionObj = sections.find(sec => sec.id === bot.sectionId)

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

  function changeTask(action) {
    void submit({ action, botId: bot.id, taskId: task.id, expectedSessionId: sessionId }, result => {
      if (action === 'nextPart') openSession(result.sessionId, { details: true, from: sessionId })
    })
  }

  const uniqueWorkIds = new Set([
    ...botWorks.map(w => w.workId ?? w.id).filter(Boolean),
    ...botPaused.map(w => w.id ?? w.workId).filter(Boolean),
  ])
  const tabItems = [
    { id: 'overview', label: t('tabOverview') },
    { id: 'tasks', label: t('tabTasks'), badge: (visibleTasks.length + uniqueWorkIds.size + botApprovals.length) || undefined },
    { id: 'memory', label: t('tabMemory') },
    { id: 'segments', label: t('tabSegments'), badge: partIds.length > 1 ? partIds.length : undefined },
    { id: 'settings', label: t('tabSettings') },
  ]

  const taskState = task ? (current ? taskStatus(task, status) : 'historical') : undefined

  return <div className="omx-bot-inspector">
    <div className="omx-bot-inspector-header">
      <div className="omx-bot-inspector-title-wrap">
        <div className="omx-bot-inspector-title-row">
          <BotAvatar bot={bot} size={28} />
          <h2>{task?.title ?? bot.name}</h2>
          {isMain && <Badge variant="brand" size="sm">{t('mainBotBadge')}</Badge>}
          {isPrivate && <Badge variant="warning" size="sm" icon={<IconShieldOutlineRegular size={11} />}>{t('privacyBadge')}</Badge>}
          {bot.role && <Badge variant="neutral" size="sm">{bot.role}</Badge>}
          {taskState && <Badge
            variant={taskState === 'done' ? 'success' : (taskState === 'waitingApproval' ? 'warning' : 'default')}
            size="sm"
          >{t(taskState)}</Badge>}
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
          aria-label={t('deleteBot')}
          title={deleteBlocked ? t('deleteMainBlocked') : t('deleteBot')}
          disabled={busy || readOnly || deleteBlocked}
          onClick={() => setDeleting(true)}
        >
          <IconTrashOutline16 size={14} />
        </IconButton>
      </div>
    </div>

    <Tabs
      className="omx-bot-tabs"
      size="sm"
      variant="underline"
      items={tabItems}
      activeId={activeTab}
      onChange={setActiveTab}
    />

    <CommandError t={t} code={error} dismiss={dismissError} />

    {activeTab === 'overview' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('tabOverview')}>
      {task && <div className="omx-bot-card">
        {current && !TERMINAL_TASK_STATUSES.has(task.status) && <div className="omx-bot-inspector-actions">
          <Button size="sm" disabled={!canChangeTask || busy || readOnly} onClick={() => changeTask('nextPart')}>{t('nextPart')}</Button>
          <Button size="sm" variant="outline" disabled={!canChangeTask || busy || readOnly} onClick={() => changeTask('finishTask')}>{t('finish')}</Button>
        </div>}
        <SessionRow
          sessionId={bot.sessionId}
          openSession={id => openSession(id, { details: true, from: sessionId })}
          icon={PART_ICON}
          label={t('main')}
          t={t}
        />
      </div>}

      <div className="omx-bot-card">
        <div className="omx-bot-card-head">
          <span className="omx-bot-field-label">{t('instructions')}</span>
          {!soulEditing && (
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
        </div>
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
        <Divider />
        <dl className="omx-bot-kv-list">
          <div className="omx-bot-kv-row">
            <dt>{t('model')}</dt>
            <dd>{bot.model || t('modelDefault')}</dd>
          </div>
          <div className="omx-bot-kv-row">
            <dt>{t('effort')}</dt>
            <dd>{bot.effort || t('effortDefault')}</dd>
          </div>
          <div className="omx-bot-kv-row">
            <dt>{t('agentPreset')}</dt>
            <dd>{bot.agentPreset || t('agentPresetDefault')}</dd>
          </div>
          <div className="omx-bot-kv-row">
            <dt>{t('permission')}</dt>
            <dd>{bot.permission || t('permissionDefault')}</dd>
          </div>
          <div className="omx-bot-kv-row">
            <dt>{t('workspace')}</dt>
            <dd>{bot.workDir || bot.workspaceId || t('none')}</dd>
          </div>
          <div className="omx-bot-kv-row">
            <dt>{t('extraDirs')}</dt>
            <dd>{isPrivate ? t('privacyExtraDirsNone') : (bot.extraDirs?.length ? bot.extraDirs.join(', ') : t('none'))}</dd>
          </div>
          <div className="omx-bot-kv-row">
            <dt>{t('section')}</dt>
            <dd>{sectionObj?.name || t('sectionNone')}</dd>
          </div>
        </dl>
      </div>

      <div className="omx-bot-inspector-actions">
        <Button size="sm" variant="primary" disabled={busy || readOnly} onClick={() => setNewTask(true)}>{t('createTask')}</Button>
        <Button size="sm" variant="outline" disabled={busy || readOnly} onClick={() => setEditing(true)}>{t('editBot')}</Button>
      </div>
    </div>}

    {activeTab === 'tasks' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('tabTasks')}>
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

      {botApprovals.length > 0 && <div className="omx-bot-card">
        <span className="omx-task-section-title">{t('pendingApprovals')}</span>
        {botApprovals.map(entry => (
          <div key={entry.id} className="omx-approval-card">
            <div className="omx-task-meta">
              {entry.toolName && <Badge size="sm" variant="warning">{entry.toolName}</Badge>}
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
                size="xs"
                variant="outline"
                disabled={readOnly || entry.answerable === false || taskBusyKey !== undefined || !botsClient?.resolveApproval}
                loading={taskBusyKey === `reject:${entry.id}`}
                onClick={() => void runTaskAction(`reject:${entry.id}`, () => botsClient.resolveApproval(entry.id, 'rejected'))}
              >
                {t('reject')}
              </Button>
            </div>
          </div>
        ))}
      </div>}

      {botPaused.length > 0 && <div className="omx-bot-card">
        <span className="omx-task-section-title">{t('pausedWorks')}</span>
        {botPaused.map(work => (
          <div key={work.id} className="omx-pause-card">
            <div className="omx-task-meta">
              <Badge size="sm" variant="warning">{`#${work.ref ?? work.id}`}</Badge>
              <span className="omx-task-name">
                {[work.fromName ?? botNameById.get(work.from) ?? work.from, work.toName ?? botNameById.get(work.to) ?? work.to].filter(Boolean).join(' -> ')}
              </span>
            </div>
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
        ))}
      </div>}

      {(botWorks.length > 0 || (waitingEntry?.waits?.length ?? 0) > 0) && <div className="omx-bot-card">
        <span className="omx-task-section-title">{t('delegations')}</span>
        {waitingEntry?.waits?.length > 0 && (
          <p className="omx-bot-caption">
            {`${t('waitingFor')}: ${waitingEntry.waits.map(w => w.name ?? w.to ?? w.room ?? w.id).join(', ')}`}
          </p>
        )}
        {botWorks.map(work => (
          <div key={work.workId} className="omx-work-card">
            <div className="omx-task-meta">
              <Badge size="sm" variant="neutral">{`#${work.ref ?? work.workId}`}</Badge>
              <span className="omx-task-name">
                {[botNameById.get(work.fromBotId) ?? work.fromBotId, botNameById.get(work.toBotId) ?? work.toBotId].filter(Boolean).join(' -> ')}
              </span>
              <Badge size="sm" variant="default">{t(workStatusLabelKey(work.status))}</Badge>
            </div>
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
        ))}
      </div>}

      {activeBotTasks.length > 0 && <div className="omx-bot-card">
        <span className="omx-task-section-title">{t('activeTasks')}</span>
        {activeBotTasks.map(item => (
          <div key={item.id} className="omx-task-card">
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
              <Badge size="sm" variant="neutral">{t(originLabelKey(item.origin))}</Badge>
            </div>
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
        ))}
      </div>}

      {completedBotTasks.length > 0 && <div className="omx-bot-card">
        <span className="omx-task-section-title">{t('completedTasks')}</span>
        {completedBotTasks.map(item => (
          <div key={item.id} className="omx-task-card">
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
              <Badge size="sm" variant="neutral">{t(originLabelKey(item.origin))}</Badge>
            </div>
            <div className="omx-task-actions">
              {botsClient?.readTaskReport && <Button size="xs" variant="outline" onClick={() => setReportTask(item)}>
                {t('viewReport')}
              </Button>}
            </div>
          </div>
        ))}
      </div>}

      {visibleTasks.length === 0 && botWorks.length === 0 && botPaused.length === 0 && botApprovals.length === 0 && (
        <EmptyState compact icon={<IconChecklistOutlineRegular size={20} />} title={t('noTasks')} />
      )}
    </div>}

    {activeTab === 'memory' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('tabMemory')}>
      <MemoryPanel
        owner={{ botId: bot.id, name: bot.name }}
        botsClient={botsClient}
        readOnly={readOnly}
        prefs={snapshot.prefs}
        t={t}
      />
    </div>}

    {activeTab === 'segments' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('tabSegments')}>
      <div className="omx-bot-card">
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
      <div className="omx-bot-placeholder-note">
        <span className="omx-bot-placeholder-title">{t('history')}</span>
        <p className="omx-bot-placeholder-desc">{t('m4SegmentsPlaceholder')}</p>
      </div>
    </div>}

    {activeTab === 'settings' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('tabSettings')}>
      {readOnly && <p className="omx-bot-caption">{t('readOnlyWindowHint')}</p>}
      <div className="omx-bot-card">
        <div className="omx-bot-field">
          <span className="omx-bot-field-label">{t('model')}</span>
          <DropdownSelect
            aria-label={t('model')}
            value={pendingModel !== undefined ? pendingModel : (bot.model ?? '')}
            options={modelOptions}
            searchable
            searchPlaceholder={t('modelSearchPlaceholder')}
            emptyText={t('modelEmptySearch')}
            disabled={busy || readOnly}
            onChange={next => {
              const callVersion = scopeVersionRef.current
              setPendingModel(next)
              const nextIsLocal = Boolean(next && next.startsWith('local-'))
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
            }}
          />
        </div>
        {!hideEffort && <div className="omx-bot-field">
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
        </div>}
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
        <div className="omx-bot-field">
          <span className="omx-bot-field-label">{t('permission')}</span>
          <DropdownSelect
            aria-label={t('permission')}
            value={bot.permission ?? ''}
            options={permissionOptions}
            disabled={busy || readOnly}
            onChange={next => {
              void submit({ action: 'updateBot', botId: bot.id, permission: next || null })
            }}
          />
          {isPrivate && <span className="omx-bot-caption">{t('privacyPermissionHint')}</span>}
        </div>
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
        <div className="omx-bot-field">
          <span className="omx-bot-field-label">{t('avatar')}</span>
          <div className="omx-avatar-picker-head">
            <BotAvatar bot={bot} size={48} className="omx-avatar-preview" label={t('avatar')} />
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
        <div className="omx-bot-field">
          <span className="omx-bot-field-label">{t('color')}</span>
          <div className="omx-bot-swatches" role="group" aria-label={t('color')}>
            {DEFAULT_BOT_COLORS.map(swatch => (
              <Button
                key={swatch}
                size="xs"
                variant="ghost"
                className="omx-bot-swatch"
                data-color={swatch}
                aria-label={t('colorLabel', { color: swatch })}
                aria-pressed={(bot.color || 'green') === swatch}
                disabled={busy || readOnly}
                onClick={() => {
                  void submit({ action: 'updateBot', botId: bot.id, color: swatch })
                }}
              />
            ))}
          </div>
        </div>
      </div>

      <div className="omx-bot-switch-row">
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

      <div className="omx-bot-card omx-privacy-card">
        <div className="omx-privacy-head">
          <span className="omx-privacy-title">
            <IconShieldOutlineRegular size={14} aria-hidden="true" />
            <span>{t('privacyTitle')}</span>
          </span>
          <Badge size="sm" variant={isPrivate ? 'warning' : 'neutral'}>
            {t(isPrivate ? 'privacyEnabled' : 'privacyDisabled')}
          </Badge>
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
            {t('teamSettings')}
          </Button>
          {privateArchives.length > 0 && (
            <Badge size="sm" variant="warning">{privateArchives.length}</Badge>
          )}
        </div>
      </div>

      <div className="omx-bot-danger-zone">
        <Button
          size="sm"
          variant="outline"
          disabled={busy || readOnly}
          onClick={() => { void submit({ action: 'stopBot', botId: bot.id }) }}
        >
          {t('stopBot')}
        </Button>
      </div>

      <Divider />

      <div className="omx-bot-card omx-privacy-card">
        <div className="omx-privacy-head">
          <span className="omx-privacy-title">{t('m6CliTitle')}</span>
          <Badge size="sm" variant={isLocalModel ? 'info' : 'neutral'}>
            {isLocalModel ? (selectedModelMeta?.label || selectedModelMeta?.name || bot.model) : t('engineBuiltIn')}
          </Badge>
        </div>
        {isPrivate && isLocalModel && (
          <p className="omx-local-cli-disclosure" role="note">{t('privateLocalCliDisclosure')}</p>
        )}
        <div className="omx-bot-inspector-actions">
          <Button
            size="sm"
            variant="outline"
            leadingIcon={<IconSettingsOutlineRegular size={14} />}
            onClick={() => {
              setTeamSettingsTab('local-agents')
              setTeamSettingsOpen(true)
            }}
          >
            {t('manageLocalAgents')}
          </Button>
        </div>
      </div>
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
      readCatalogs={readCatalogs}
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
