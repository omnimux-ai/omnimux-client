import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Badge, Button, Divider, Drawer, DropdownSelect, EmptyState,
  IconButton, IconCloseOutline16, IconTrashOutline16, InputField, Tabs,
} from 'dsh-ui-kit'
import { hasDesktopFilePicker, requestFilePicker } from 'dsh-ui-kit/native-file-picker'
import {
  IconChecklistOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { MAX_EXTRA_DIRS, PERMISSION_PRESETS } from '../protocol.js'
import { BotAvatar } from './avatar-art.jsx'
import { DeleteGroupConfirmModal, errorKey } from './commands.jsx'
import { MemoryPanel } from './MemoryPanel.jsx'

const OPEN_TASK_STATUSES = new Set(['active', 'review', 'blocked'])

function goalStatusMeta(status) {
  if (status === 'active') return { key: 'goalStatusActive', variant: 'brand' }
  if (status === 'paused') return { key: 'goalStatusPaused', variant: 'warning' }
  if (status === 'complete') return { key: 'goalStatusComplete', variant: 'success' }
  if (status === 'stopped') return { key: 'goalStatusStopped', variant: 'neutral' }
  return { key: 'goalStatusDrafting', variant: 'default' }
}

function stageStatusMeta(status) {
  if (status === 'passed') return { key: 'goalStagePassed', variant: 'success' }
  if (status === 'active') return { key: 'goalStageActive', variant: 'brand' }
  return { key: 'goalStagePending', variant: 'neutral' }
}

function taskBoardStatusMeta(status) {
  if (status === 'done') return { key: 'taskStatusDone', variant: 'success' }
  if (status === 'cancelled') return { key: 'taskStatusCancelled', variant: 'neutral' }
  if (status === 'blocked') return { key: 'taskStatusBlocked', variant: 'error' }
  if (status === 'review') return { key: 'taskStatusReview', variant: 'warning' }
  return { key: 'taskStatusActive', variant: 'brand' }
}

function useIsNarrowViewport() {
  const [narrow, setNarrow] = useState(() => (
    typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth > 0
      ? window.innerWidth < 960
      : false
  ))

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const update = () => {
      if (typeof window.innerWidth === 'number' && window.innerWidth > 0) {
        setNarrow(window.innerWidth < 960)
      }
    }
    update()
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('resize', update)
    }
  }, [])

  return narrow
}

export function GroupDrawer({
  open,
  activeTab = 'settings',
  onTabChange,
  onClose,
  room,
  bots = [],
  sections = [],
  readOnly = false,
  prefs,
  botsClient,
  readCatalogs,
  t,
  onRoomDeleted,
}) {
  const isNarrow = useIsNarrowViewport()
  const replyModeId = useId()
  const adminId = useId()
  const permissionId = useId()
  const sectionFieldId = useId()
  const noticeFieldId = useId()
  const goalBriefId = useId()

  const roomKey = room?.id ?? ''
  const [lastSyncedRoom, setLastSyncedRoom] = useState('')
  const [name, setName] = useState('')
  const [members, setMembers] = useState([])
  const [admin, setAdmin] = useState('')
  const [replyMode, setReplyMode] = useState('everyone')
  const [permission, setPermission] = useState('')
  const [workDir, setWorkDir] = useState('')
  const [extraDirs, setExtraDirs] = useState([])
  const [extraDirInput, setExtraDirInput] = useState('')
  const [sectionId, setSectionId] = useState('')
  const [notice, setNotice] = useState('')

  const [goalTitleDraft, setGoalTitleDraft] = useState('')
  const [goalBriefDraft, setGoalBriefDraft] = useState('')
  const [todoDraft, setTodoDraft] = useState('')
  const [noteDrafts, setNoteDrafts] = useState({})
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [busyKey, setBusyKey] = useState()
  const [actionError, setActionError] = useState()
  const [catalogs, setCatalogs] = useState({ permissions: { options: [] } })

  const mountedRef = useRef(true)
  const inFlightRef = useRef(null)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const syncStamp = room ? `${room.id}:${room.name ?? ''}:${room.mode ?? ''}:${room.admin ?? ''}:${room.permission ?? ''}:${room.workDir ?? ''}:${room.sectionId ?? ''}:${room.notice ?? ''}:${(room.members ?? []).join(',')}:${(room.extraDirs ?? []).join(',')}` : ''
  if (room && lastSyncedRoom !== syncStamp) {
    setLastSyncedRoom(syncStamp)
    setName(room.name ?? '')
    setMembers([...(room.members ?? [])])
    setAdmin(room.admin ?? '')
    setReplyMode(room.mode ?? 'everyone')
    setPermission(room.permission && room.permission !== 'default' ? room.permission : '')
    setWorkDir(room.workDir ?? '')
    setExtraDirs([...(room.extraDirs ?? [])])
    setSectionId(room.sectionId ?? '')
    setNotice(room.notice ?? '')
    if (lastSyncedRoom.split(':')[0] !== room.id) {
      setGoalTitleDraft('')
      setGoalBriefDraft('')
      setTodoDraft('')
      setNoteDrafts({})
      setConfirmDelete(false)
      setActionError(undefined)
    }
  }

  useEffect(() => {
    if (!open || activeTab !== 'settings' || typeof readCatalogs !== 'function') return undefined
    let cancelled = false
    readCatalogs({ fresh: false, fit: false }).then(data => {
      if (!cancelled && data) setCatalogs(data)
    }).catch(err => {
      if (!cancelled) console.debug?.('omnimux-bots: drawer catalog load skipped', err?.code ?? err?.message)
    })
    return () => { cancelled = true }
  }, [open, activeTab, readCatalogs])

  const eligibleBots = useMemo(
    () => bots.filter(bot => bot.private !== true),
    [bots],
  )
  const botNameById = useMemo(
    () => new Map(bots.map(b => [b.id, b.name])),
    [bots],
  )

  const adminOptions = useMemo(() => {
    const selectedSet = new Set(members)
    return [
      { value: '', label: t('groupAdminNone') },
      ...eligibleBots.filter(b => selectedSet.has(b.id)).map(b => ({ value: b.id, label: b.name })),
    ]
  }, [eligibleBots, members, t])

  const replyModeOptions = useMemo(() => [
    { value: 'everyone', label: t('replyModeEveryone') },
    { value: 'admin', label: t('replyModeAdmin') },
  ], [t])

  const permissionOptions = useMemo(() => {
    const raw = catalogs.permissions?.options?.length
      ? catalogs.permissions.options
      : PERMISSION_PRESETS.map(value => ({ value, name: value }))
    const opts = [{ value: '', label: t('permissionDefault') }]
    const seen = new Set([''])
    for (const item of raw) {
      if (!item?.value || seen.has(item.value)) continue
      seen.add(item.value)
      opts.push({ value: item.value, label: item.name || item.value })
    }
    if (permission && !seen.has(permission)) {
      opts.push({ value: permission, label: permission })
    }
    return opts
  }, [catalogs.permissions, permission, t])

  const sectionOptions = useMemo(() => [
    { value: '', label: t('sectionNone') },
    ...[...sections].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(sec => ({
      value: sec.id,
      label: sec.name,
    })),
  ], [sections, t])

  if (!open || !room) return null

  const rawTasks = room.tasks && typeof room.tasks === 'object' ? Object.values(room.tasks) : []
  const openTasks = rawTasks.filter(item => OPEN_TASK_STATUSES.has(item?.status))
  const pastTasks = rawTasks.filter(item => item && !OPEN_TASK_STATUSES.has(item.status))
  const todos = Array.isArray(room.todos) ? room.todos : []
  const hasDoneTodos = todos.some(item => item?.done)
  const goal = room.goal

  const tabItems = [
    { id: 'settings', label: t('groupTabSettings') },
    { id: 'tasks', label: t('groupTabTasks'), badge: openTasks.length || undefined },
    { id: 'todos', label: t('groupTabTodos'), badge: todos.filter(item => !item.done).length || undefined },
    { id: 'memory', label: t('groupTabMemory') },
  ]

  async function runGuarded(key, fn) {
    if (inFlightRef.current !== null || busyKey !== undefined || readOnly) return
    const token = {}
    inFlightRef.current = token
    setBusyKey(key)
    setActionError(undefined)
    try {
      return await fn()
    } catch (cause) {
      if (mountedRef.current) setActionError(cause?.code ?? 'internal')
      return undefined
    } finally {
      if (inFlightRef.current === token) inFlightRef.current = null
      if (mountedRef.current) setBusyKey(undefined)
    }
  }

  function toggleMember(botId) {
    setMembers(prev => {
      const exists = prev.includes(botId)
      const next = exists ? prev.filter(id => id !== botId) : [...prev, botId]
      if (exists && admin === botId) setAdmin(next[0] ?? '')
      return next
    })
  }

  function addExtraDir() {
    const clean = extraDirInput.trim()
    if (!clean || extraDirs.includes(clean) || extraDirs.length >= MAX_EXTRA_DIRS) return
    setExtraDirs([...extraDirs, clean])
    setExtraDirInput('')
  }

  const validMembers = members.length >= 2 && members.length <= 12
  const canSaveSettings = validMembers && name.trim() !== '' && !readOnly && busyKey === undefined

  async function handleSaveSettings(event) {
    event.preventDefault()
    if (!canSaveSettings || !botsClient?.updateGroup) return
    await runGuarded('save-settings', () => botsClient.updateGroup(room.id, {
      name: name.trim(),
      members,
      admin: admin || null,
      reply_mode: replyMode,
      permission: permission || null,
      work_dir: workDir.trim() || null,
      extra_dirs: extraDirs,
      sectionId: sectionId || null,
      notice: notice.trim(),
    }))
  }

  async function handleDraftGoal(event) {
    event.preventDefault()
    if (!goalBriefDraft.trim() || !botsClient?.applyGroupGoal) return
    const res = await runGuarded('goal-draft', () => botsClient.applyGroupGoal(room.id, {
      action: 'draft',
      ...(goalTitleDraft.trim() ? { title: goalTitleDraft.trim() } : {}),
      brief: goalBriefDraft.trim(),
    }))
    if (res && mountedRef.current) {
      setGoalTitleDraft('')
      setGoalBriefDraft('')
    }
  }

  async function handleAddTodo(event) {
    event.preventDefault()
    const clean = todoDraft.trim()
    if (!clean || !botsClient?.applyGroupTodo) return
    const res = await runGuarded('todo-add', () => botsClient.applyGroupTodo(room.id, {
      action: 'add',
      text: clean,
    }))
    if (res && mountedRef.current) setTodoDraft('')
  }

  async function handleAddTaskNote(task) {
    const clean = String(noteDrafts[task.id] ?? '').trim()
    if (!clean || !botsClient?.applyGroupTask) return
    const res = await runGuarded(`task-note:${task.id}`, () => botsClient.applyGroupTask(room.id, {
      action: 'note',
      id: task.id,
      botId: task.botId,
      by: 'user',
      text: clean,
    }))
    if (res && mountedRef.current) {
      setNoteDrafts(prev => ({ ...prev, [task.id]: '' }))
    }
  }

  const drawerContent = <div className="omx-room-drawer-content">
    <Tabs
      className="omx-bot-tabs"
      size="sm"
      variant="underline"
      items={tabItems}
      activeId={activeTab}
      onChange={id => onTabChange?.(id)}
    />

    {actionError && <p className="omx-task-error" role="alert">{t(errorKey(actionError))}</p>}

    {activeTab === 'settings' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('groupTabSettings')}>
      <div className="omx-room-goal-card">
        <div className="omx-task-meta">
          <span className="omx-task-section-title">{t('goalLabel')}</span>
          {goal && <Badge size="sm" variant={goalStatusMeta(goal.status).variant}>
            {t(goalStatusMeta(goal.status).key)}
          </Badge>}
          {goal && goal.stages?.length > 0 && <Badge size="sm" variant="neutral">
            {t('goalStageProgress', {
              current: Math.min(Math.max((Number.isFinite(goal.current) ? goal.current : 0) + 1, 1), goal.stages.length),
              total: goal.stages.length,
            })}
          </Badge>}
        </div>

        {goal ? <>
          {goal.title && <div className="omx-task-name">{goal.title}</div>}
          {(goal.objective || goal.brief) && <p className="omx-task-desc">{goal.objective || goal.brief}</p>}
          {Array.isArray(goal.stages) && goal.stages.length > 0 && <ol className="omx-room-stage-list">
            {goal.stages.map((stage, idx) => {
              const sMeta = stageStatusMeta(stage.status)
              return <li key={stage.id ?? idx} className="omx-room-stage-item">
                <div className="omx-task-meta">
                  <span className="omx-task-name">{`${idx + 1}. ${stage.title}`}</span>
                  <Badge size="sm" variant={sMeta.variant}>{t(sMeta.key)}</Badge>
                </div>
                {Array.isArray(stage.tasks) && stage.tasks.length > 0 && <ul className="omx-room-stage-tasks">
                  {stage.tasks.map((st, sIdx) => (
                    <li key={st.id ?? sIdx}>
                      <span>{botNameById.get(st.botId) ?? st.botId}</span>
                      <span>{st.task}</span>
                    </li>
                  ))}
                </ul>}
              </li>
            })}
          </ol>}
          <div className="omx-task-actions">
            {goal.status === 'active' && <Button
              size="xs"
              variant="outline"
              disabled={readOnly || busyKey !== undefined}
              loading={busyKey === 'goal-pause'}
              onClick={() => void runGuarded('goal-pause', () => botsClient.applyGroupGoal(room.id, { action: 'pause' }))}
            >
              {t('goalPause')}
            </Button>}
            {goal.status === 'paused' && <Button
              size="xs"
              variant="primary"
              disabled={readOnly || busyKey !== undefined}
              loading={busyKey === 'goal-resume'}
              onClick={() => void runGuarded('goal-resume', () => botsClient.applyGroupGoal(room.id, { action: 'resume' }))}
            >
              {t('goalResume')}
            </Button>}
            {(goal.status === 'drafting' || goal.status === 'active' || goal.status === 'paused') && <Button
              size="xs"
              variant="outline"
              disabled={readOnly || busyKey !== undefined}
              loading={busyKey === 'goal-stop'}
              onClick={() => void runGuarded('goal-stop', () => botsClient.applyGroupGoal(room.id, {
                action: 'stop',
                reason: t('goalStopReasonDefault'),
              }))}
            >
              {t('goalStop')}
            </Button>}
            <Button
              size="xs"
              variant="ghost"
              disabled={readOnly || busyKey !== undefined}
              loading={busyKey === 'goal-clear'}
              onClick={() => void runGuarded('goal-clear', () => botsClient.applyGroupGoal(room.id, { action: 'clear' }))}
            >
              {t('goalClear')}
            </Button>
          </div>
        </> : <form className="omx-bot-form" onSubmit={handleDraftGoal}>
          <InputField
            aria-label={t('goalTitlePlaceholder')}
            placeholder={t('goalTitlePlaceholder')}
            value={goalTitleDraft}
            disabled={readOnly || busyKey !== undefined}
            onChange={event => setGoalTitleDraft(event.target.value)}
          />
          <div className="omx-bot-field">
            <label className="omx-sr-only" htmlFor={goalBriefId}>{t('goalDraftPlaceholder')}</label>
            <textarea
              id={goalBriefId}
              value={goalBriefDraft}
              maxLength={2000}
              placeholder={t('goalDraftPlaceholder')}
              disabled={readOnly || busyKey !== undefined}
              onChange={event => setGoalBriefDraft(event.target.value)}
            />
          </div>
          <div className="omx-task-actions">
            <Button
              type="submit"
              size="xs"
              variant="primary"
              disabled={readOnly || !goalBriefDraft.trim() || busyKey !== undefined}
              loading={busyKey === 'goal-draft'}
            >
              {t('goalStartDraft')}
            </Button>
          </div>
        </form>}
      </div>

      <Divider />

      <form className="omx-bot-form" onSubmit={handleSaveSettings}>
        <InputField
          label={t('groupName')}
          required
          maxLength={60}
          value={name}
          disabled={readOnly || busyKey !== undefined}
          onChange={event => setName(event.target.value)}
        />

        <div className="omx-bot-field">
          <span className="omx-bot-field-label">{t('groupMembers')}</span>
          <div className="omx-group-member-grid" role="group" aria-label={t('groupMembers')}>
            {eligibleBots.map(bot => {
              const checked = members.includes(bot.id)
              return <label key={bot.id} className="omx-group-member-option" data-checked={checked || undefined}>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={readOnly || busyKey !== undefined}
                  onChange={() => toggleMember(bot.id)}
                />
                <BotAvatar bot={bot} size={16} />
                <span className="omx-bot-row-name">{bot.name}</span>
              </label>
            })}
          </div>
          <span className="omx-bot-caption">{t('groupMembersHint', { count: members.length })}</span>
        </div>

        <div className="omx-bot-field">
          <label className="omx-bot-field-label" htmlFor={replyModeId}>{t('replyMode')}</label>
          <DropdownSelect
            id={replyModeId}
            aria-label={t('replyMode')}
            value={replyMode}
            options={replyModeOptions}
            onChange={setReplyMode}
            disabled={readOnly || busyKey !== undefined}
          />
        </div>

        <div className="omx-bot-field">
          <label className="omx-bot-field-label" htmlFor={adminId}>{t('groupAdmin')}</label>
          <DropdownSelect
            id={adminId}
            aria-label={t('groupAdmin')}
            value={admin}
            options={adminOptions}
            onChange={setAdmin}
            disabled={readOnly || busyKey !== undefined}
          />
        </div>

        <div className="omx-bot-field">
          <label className="omx-bot-field-label" htmlFor={permissionId}>{t('permission')}</label>
          <DropdownSelect
            id={permissionId}
            aria-label={t('permission')}
            value={permission}
            options={permissionOptions}
            onChange={setPermission}
            disabled={readOnly || busyKey !== undefined}
          />
        </div>

        <div className="omx-bot-field">
          <label className="omx-bot-field-label" htmlFor={sectionFieldId}>{t('section')}</label>
          <DropdownSelect
            id={sectionFieldId}
            aria-label={t('section')}
            value={sectionId}
            options={sectionOptions}
            onChange={setSectionId}
            disabled={readOnly || busyKey !== undefined}
          />
        </div>

        <div className="omx-bot-dir-add">
          <div className="omx-bot-dir-input">
            <InputField
              label={t('groupDir')}
              placeholder={t('workDirPlaceholder')}
              value={workDir}
              disabled={readOnly || busyKey !== undefined}
              onChange={event => setWorkDir(event.target.value)}
            />
          </div>
          {hasDesktopFilePicker() && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={readOnly || busyKey !== undefined}
              onClick={() => {
                void requestFilePicker(
                  { kind: 'directory', multiple: false, prompt: t('groupDir') },
                  async () => ({ ok: false, status: 503, body: { path: null } }),
                ).then(res => {
                  if (res?.ok && res.body?.path) setWorkDir(res.body.path)
                })
              }}
            >
              {t('browseFolder')}
            </Button>
          )}
        </div>

        <div className="omx-bot-field">
          <span className="omx-bot-field-label">{t('extraDirs')}</span>
          {extraDirs.length > 0 && <div className="omx-bot-dir-list">
            {extraDirs.map(dir => <div key={dir} className="omx-bot-dir-chip">
              <span className="omx-bot-dir-path" title={dir}>{dir}</span>
              <IconButton
                size="xs"
                variant="ghost"
                aria-label={t('removeDir', { path: dir })}
                disabled={readOnly || busyKey !== undefined}
                onClick={() => setExtraDirs(extraDirs.filter(item => item !== dir))}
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
                disabled={readOnly || busyKey !== undefined || extraDirs.length >= MAX_EXTRA_DIRS}
                onChange={event => setExtraDirInput(event.target.value)}
              />
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={readOnly || busyKey !== undefined || !extraDirInput.trim() || extraDirs.length >= MAX_EXTRA_DIRS}
              onClick={addExtraDir}
            >
              {t('addDir')}
            </Button>
          </div>
        </div>

        <div className="omx-bot-field">
          <label className="omx-bot-field-label" htmlFor={noticeFieldId}>{t('groupNotice')}</label>
          <textarea
            id={noticeFieldId}
            value={notice}
            maxLength={2000}
            placeholder={t('groupNoticePlaceholder')}
            disabled={readOnly || busyKey !== undefined}
            onChange={event => setNotice(event.target.value)}
          />
        </div>

        <div className="omx-bot-danger-zone">
          <Button
            type="submit"
            size="sm"
            variant="primary"
            disabled={!canSaveSettings}
            loading={busyKey === 'save-settings'}
          >
            {t('save')}
          </Button>
          <Button
            size="sm"
            variant="danger"
            disabled={readOnly || busyKey !== undefined}
            onClick={() => setConfirmDelete(true)}
          >
            {t('deleteGroup')}
          </Button>
        </div>
      </form>
    </div>}

    {activeTab === 'tasks' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('groupTabTasks')}>
      {openTasks.length > 0 && <div className="omx-task-section">
        <span className="omx-task-section-title">{t('openTasksSection')}</span>
        {openTasks.map(task => {
          const meta = taskBoardStatusMeta(task.status)
          const draft = noteDrafts[task.id] ?? ''
          return <div key={task.id} className="omx-task-card">
            <div className="omx-task-meta">
              <span className="omx-task-name">{task.goal}</span>
              <Badge size="sm" variant={meta.variant}>{t(meta.key)}</Badge>
              <Badge size="sm" variant="neutral">{botNameById.get(task.botId) ?? task.botId}</Badge>
            </div>
            {task.progress && <p className="omx-task-desc">{task.progress}</p>}
            {task.blocked?.cause && <p className="omx-task-error">
              {`${t('taskBlockedBy')}: ${task.blocked.cause}`}
            </p>}
            {Array.isArray(task.notes) && task.notes.length > 0 && <ul className="omx-room-note-list">
              {task.notes.map((n, idx) => <li key={idx}>{n.text}</li>)}
            </ul>}
            <div className="omx-task-send-row">
              <div className="omx-task-send-input">
                <InputField
                  aria-label={t('taskNotePlaceholder')}
                  placeholder={t('taskNotePlaceholder')}
                  value={draft}
                  disabled={readOnly || busyKey !== undefined}
                  onChange={event => setNoteDrafts(prev => ({ ...prev, [task.id]: event.target.value }))}
                />
              </div>
              <Button
                size="xs"
                variant="outline"
                disabled={readOnly || !draft.trim() || busyKey !== undefined}
                loading={busyKey === `task-note:${task.id}`}
                onClick={() => void handleAddTaskNote(task)}
              >
                {t('taskAddNote')}
              </Button>
            </div>
            <div className="omx-task-actions">
              <Button
                size="xs"
                variant="outline"
                disabled={readOnly || busyKey !== undefined}
                loading={busyKey === `task-cancel:${task.id}`}
                onClick={() => void runGuarded(`task-cancel:${task.id}`, () => botsClient.applyGroupTask(room.id, {
                  action: 'cancel',
                  id: task.id,
                  bot: task.botId,
                }))}
              >
                {t('taskCancel')}
              </Button>
            </div>
          </div>
        })}
      </div>}

      {pastTasks.length > 0 && <div className="omx-task-section">
        <span className="omx-task-section-title">{t('pastTasksSection')}</span>
        {pastTasks.map(task => {
          const meta = taskBoardStatusMeta(task.status)
          return <div key={task.id} className="omx-task-card">
            <div className="omx-task-meta">
              <span className="omx-task-name">{task.goal}</span>
              <Badge size="sm" variant={meta.variant}>{t(meta.key)}</Badge>
              <Badge size="sm" variant="neutral">{botNameById.get(task.botId) ?? task.botId}</Badge>
            </div>
            {(task.result || task.reason) && <p className="omx-task-desc">{task.result || task.reason}</p>}
          </div>
        })}
      </div>}

      {rawTasks.length === 0 && <EmptyState
        compact
        icon={<IconChecklistOutlineRegular size={20} />}
        title={t('taskBoardEmpty')}
      />}
    </div>}

    {activeTab === 'todos' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('groupTabTodos')}>
      <form className="omx-bot-dir-add" onSubmit={handleAddTodo}>
        <div className="omx-bot-dir-input">
          <InputField
            aria-label={t('todoAddPlaceholder')}
            placeholder={t('todoAddPlaceholder')}
            value={todoDraft}
            disabled={readOnly || busyKey !== undefined}
            onChange={event => setTodoDraft(event.target.value)}
          />
        </div>
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={readOnly || !todoDraft.trim() || busyKey !== undefined}
          loading={busyKey === 'todo-add'}
        >
          {t('todoAdd')}
        </Button>
      </form>

      {todos.length > 0 ? <div className="omx-room-todo-list">
        {todos.map(item => (
          <div key={item.id} className="omx-room-todo-row">
            <label className="omx-room-todo-check">
              <input
                type="checkbox"
                checked={Boolean(item.done)}
                disabled={readOnly || busyKey !== undefined}
                onChange={() => void runGuarded(`todo-check:${item.id}`, () => botsClient.applyGroupTodo(room.id, {
                  action: 'check',
                  id: item.id,
                  done: !item.done,
                }))}
              />
              <span className="omx-room-todo-text" data-done={item.done || undefined}>{item.text}</span>
            </label>
            <IconButton
              size="xs"
              variant="ghost"
              aria-label={t('todoRemove')}
              title={t('todoRemove')}
              disabled={readOnly || busyKey !== undefined}
              onClick={() => void runGuarded(`todo-remove:${item.id}`, () => botsClient.applyGroupTodo(room.id, {
                action: 'remove',
                id: item.id,
              }))}
            >
              <IconTrashOutline16 size={13} />
            </IconButton>
          </div>
        ))}
      </div> : <EmptyState
        compact
        icon={<IconChecklistOutlineRegular size={20} />}
        title={t('todosEmpty')}
      />}

      {hasDoneTodos && <div className="omx-task-actions">
        <Button
          size="xs"
          variant="outline"
          disabled={readOnly || busyKey !== undefined}
          loading={busyKey === 'todo-clear'}
          onClick={() => void runGuarded('todo-clear', () => botsClient.applyGroupTodo(room.id, { action: 'clear' }))}
        >
          {t('todoClearDone')}
        </Button>
      </div>}
    </div>}

    {activeTab === 'memory' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('groupTabMemory')}>
      <MemoryPanel
        owner={{ roomId: room.id, name: room.name, group: true }}
        botsClient={botsClient}
        readOnly={readOnly}
        prefs={prefs}
        t={t}
      />
    </div>}

    <DeleteGroupConfirmModal
      key={`del:${roomKey}`}
      open={confirmDelete}
      room={room}
      deleteGroup={botsClient?.deleteGroup}
      t={t}
      onClose={() => setConfirmDelete(false)}
      onDeleted={result => {
        setConfirmDelete(false)
        onRoomDeleted?.(result)
      }}
    />
  </div>

  if (isNarrow) {
    return <Drawer
      open={open}
      onClose={onClose}
      placement="right"
      width="min(100vw, 360px)"
      title={t('groupDrawerTitle')}
      closeLabel={t('close')}
      className="omx-room-drawer-sheet"
    >
      {drawerContent}
    </Drawer>
  }

  return <aside className="omx-room-drawer" aria-label={t('groupDrawerTitle')}>
    <div className="omx-room-drawer-head">
      <h2 className="omx-room-drawer-title">{t('groupDrawerTitle')}</h2>
      <IconButton
        size="xs"
        variant="ghost"
        aria-label={t('closeGroupDrawer')}
        title={t('closeGroupDrawer')}
        onClick={onClose}
      >
        <IconCloseOutline16 size={14} />
      </IconButton>
    </div>
    {drawerContent}
  </aside>
}
