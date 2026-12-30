import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Badge, Button, Drawer, DropdownSelect, EmptyState,
  IconButton, IconCloseOutline16, IconTrashOutline16, InputField, Tabs,
} from 'dsh-ui-kit'
import { hasDesktopFilePicker, requestFilePicker } from 'dsh-ui-kit/native-file-picker'
import {
  IconChecklistOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { MAX_EXTRA_DIRS } from '../protocol.js'
import { isImeComposing } from './a11y-helpers.js'
import { BotAvatar } from './avatar-art.jsx'
import { DeleteGroupConfirmModal, errorKey } from './commands.jsx'
import { MemoryPanel } from './MemoryPanel.jsx'
import { PermissionPicker } from './PermissionPicker.jsx'
import { EnvProbeReadout } from './RuntimeEnvsPanel.jsx'
import { cancelCauseLabelKey } from './store.js'
import { workStatusLabelKey } from './TaskHeaderBar.jsx'
import { InsetGroup, PanelSection, PanelStickyHeader } from './PanelPrimitives.jsx'

const OPEN_TASK_STATUSES = new Set(['active', 'review', 'blocked'])
const SETTLED_DELEGATION_STATUSES = new Set(['stopped', 'done', 'failed'])
const DEFAULT_SETTLED_DELEGATIONS = 5
const CANCEL_ARM_MS = 4000
const MAX_CLUSTER_AVATARS = 3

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
  envProfiles = [],
  delegations = [],
  readOnly = false,
  prefs,
  botsClient,
  readCatalogs,
  openSession,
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
  const [envProfileId, setEnvProfileId] = useState('')
  const [envCheckBusy, setEnvCheckBusy] = useState(false)
  const [envCheckError, setEnvCheckError] = useState('')
  const [readiness, setReadiness] = useState(null)
  const [readinessBusy, setReadinessBusy] = useState(false)
  const [readinessError, setReadinessError] = useState('')
  const [verifyOpen, setVerifyOpen] = useState(false)
  const [verifyKind, setVerifyKind] = useState('handoff')
  const [verifySummary, setVerifySummary] = useState('')
  const [verifyEvidence, setVerifyEvidence] = useState('')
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
  const [showAllDelegations, setShowAllDelegations] = useState(false)
  const [armedCancelTaskId, setArmedCancelTaskId] = useState(null)

  const mountedRef = useRef(true)
  const inFlightRef = useRef(null)
  const patchQueueRef = useRef(null)
  const pendingPatchCountRef = useRef(0)
  const roomIdRef = useRef(room?.id)
  const roomRef = useRef(room)
  const envCheckSeqRef = useRef(0)
  const readinessFetchSeqRef = useRef(0)
  const readinessMutSeqRef = useRef(0)
  const readinessMutInFlightRef = useRef(0)
  const armedCancelTimerRef = useRef(null)
  const skipBlurCommitRef = useRef(null)
  const extraDirsRef = useRef(extraDirs)
  extraDirsRef.current = extraDirs
  roomIdRef.current = room?.id
  roomRef.current = room

  function resetSettingsFromRoom(targetRoom) {
    if (!targetRoom) return
    setName(targetRoom.name ?? '')
    setMembers([...(targetRoom.members ?? [])])
    setAdmin(targetRoom.admin ?? '')
    setReplyMode(targetRoom.mode ?? 'everyone')
    setPermission(targetRoom.permission && targetRoom.permission !== 'default' ? targetRoom.permission : '')
    setWorkDir(targetRoom.workDir ?? '')
    setExtraDirs([...(targetRoom.extraDirs ?? [])])
    setEnvProfileId(targetRoom.envProfileId ?? '')
    setSectionId(targetRoom.sectionId ?? '')
    setNotice(targetRoom.notice ?? '')
  }

  function clearArmedCancel() {
    if (armedCancelTimerRef.current !== null) {
      clearTimeout(armedCancelTimerRef.current)
      armedCancelTimerRef.current = null
    }
    setArmedCancelTaskId(null)
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (armedCancelTimerRef.current !== null) {
        clearTimeout(armedCancelTimerRef.current)
        armedCancelTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    setShowAllDelegations(false)
    clearArmedCancel()
    envCheckSeqRef.current += 1
    readinessFetchSeqRef.current += 1
    readinessMutSeqRef.current += 1
    readinessMutInFlightRef.current = 0
    setEnvCheckBusy(false)
    setEnvCheckError('')
    setReadiness(null)
    setReadinessBusy(false)
    setReadinessError('')
    setVerifyOpen(false)
    setVerifySummary('')
    setVerifyEvidence('')
  }, [room?.id])

  const lastVerificationId = room?.readinessVerification?.at?.(-1)?.id
  useEffect(() => {
    if (!open || activeTab !== 'settings' || !room?.id || typeof botsClient?.readTeamReadiness !== 'function') return undefined
    const targetRoomId = room.id
    const seq = ++readinessFetchSeqRef.current
    botsClient.readTeamReadiness(targetRoomId).then(data => {
      if (
        mountedRef.current
        && roomIdRef.current === targetRoomId
        && readinessFetchSeqRef.current === seq
        && readinessMutInFlightRef.current === 0
        && data
      ) {
        setReadiness(data)
        setReadinessError('')
      }
    }).catch(err => {
      if (
        mountedRef.current
        && roomIdRef.current === targetRoomId
        && readinessFetchSeqRef.current === seq
        && readinessMutInFlightRef.current === 0
      ) {
        setReadinessError(t(errorKey(err?.code ?? 'internal')))
      }
    })
    return undefined
  }, [open, activeTab, room?.id, room?.envProfileId, room?.workDir, room?.members?.length, lastVerificationId, botsClient, t])

  useEffect(() => {
    if (!open || activeTab !== 'tasks') {
      clearArmedCancel()
    }
  }, [open, activeTab])

  const syncStamp = room ? `${room.id}:${room.name ?? ''}:${room.mode ?? ''}:${room.admin ?? ''}:${room.permission ?? ''}:${room.workDir ?? ''}:${room.sectionId ?? ''}:${room.envProfileId ?? ''}:${room.notice ?? ''}:${(room.members ?? []).join(',')}:${(room.extraDirs ?? []).join(',')}` : ''
  if (room && lastSyncedRoom !== syncStamp) {
    setLastSyncedRoom(syncStamp)
    resetSettingsFromRoom(room)
    if (lastSyncedRoom.split(':')[0] !== room.id) {
      setGoalTitleDraft('')
      setGoalBriefDraft('')
      setTodoDraft('')
      setNoteDrafts({})
      setConfirmDelete(false)
      setActionError(undefined)
      setEnvCheckBusy(false)
      setEnvCheckError('')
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
  const botById = useMemo(
    () => new Map(bots.map(b => [b.id, b])),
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

  const sectionOptions = useMemo(() => [
    { value: '', label: t('sectionNone') },
    ...[...sections].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(sec => ({
      value: sec.id,
      label: sec.name,
    })),
  ], [sections, t])

  const envProfileOptions = useMemo(() => {
    const opts = [{ value: '', label: t('envProfileNone') }]
    for (const item of Array.isArray(envProfiles) ? envProfiles : []) {
      if (item?.id) opts.push({ value: item.id, label: `${item.name} (${item.id})` })
    }
    if (envProfileId && !opts.some(item => item.value === envProfileId)) {
      opts.push({ value: envProfileId, label: envProfileId })
    }
    return opts
  }, [envProfiles, envProfileId, t])
  const boundEnvProfile = (Array.isArray(envProfiles) ? envProfiles : []).find(item => item?.id === envProfileId)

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

  function savePatch(patch) {
    if (readOnly || !botsClient?.updateGroup) return Promise.resolve(undefined)
    const targetRoomId = room.id
    pendingPatchCountRef.current += 1
    const execute = async () => {
      try {
        const res = await botsClient.updateGroup(targetRoomId, patch)
        if (mountedRef.current && roomIdRef.current === targetRoomId) {
          setActionError(undefined)
        }
        return res
      } catch (cause) {
        console.debug?.('omnimux-bots: group auto-save failed', cause?.code ?? cause?.message)
        if (mountedRef.current && roomIdRef.current === targetRoomId) {
          setActionError(cause?.code ?? 'internal')
          if (pendingPatchCountRef.current <= 1 && roomRef.current) {
            resetSettingsFromRoom(roomRef.current)
          }
        }
        return undefined
      } finally {
        pendingPatchCountRef.current = Math.max(0, pendingPatchCountRef.current - 1)
      }
    }
    const next = patchQueueRef.current ? patchQueueRef.current.then(execute) : execute()
    const tracked = next.finally(() => {
      if (patchQueueRef.current === tracked) patchQueueRef.current = null
    })
    patchQueueRef.current = tracked
    return tracked
  }

  function armTaskCancel(taskId) {
    if (armedCancelTimerRef.current !== null) clearTimeout(armedCancelTimerRef.current)
    setArmedCancelTaskId(taskId)
    armedCancelTimerRef.current = setTimeout(() => {
      armedCancelTimerRef.current = null
      if (mountedRef.current) setArmedCancelTaskId(null)
    }, CANCEL_ARM_MS)
  }

  function toggleMember(botId) {
    const exists = members.includes(botId)
    const next = exists ? members.filter(id => id !== botId) : [...members, botId]
    const nextAdmin = exists && admin === botId ? (next[0] ?? '') : admin
    setMembers(next)
    if (nextAdmin !== admin) setAdmin(nextAdmin)
    if (next.length >= 2 && next.length <= 12) {
      void savePatch({
        members: next,
        ...(nextAdmin !== (room.admin ?? '') ? { admin: nextAdmin || null } : {}),
      })
    }
  }

  function commitGroupName() {
    if (skipBlurCommitRef.current === 'name') {
      skipBlurCommitRef.current = null
      return
    }
    if (readOnly) return
    const trimmed = name.trim()
    if (!trimmed) {
      setName(room.name ?? '')
      return
    }
    if (trimmed !== (room.name ?? '')) {
      void savePatch({ name: trimmed })
    }
  }

  function commitGroupWorkDir() {
    if (skipBlurCommitRef.current === 'workDir') {
      skipBlurCommitRef.current = null
      return
    }
    if (readOnly) return
    const trimmed = workDir.trim()
    if (trimmed !== (room.workDir ?? '')) {
      void savePatch({ work_dir: trimmed || null })
    }
  }

  function commitGroupNotice() {
    if (skipBlurCommitRef.current === 'notice') {
      skipBlurCommitRef.current = null
      return
    }
    if (readOnly) return
    const trimmed = notice.trim()
    if (trimmed !== (room.notice ?? '').trim()) {
      void savePatch({ notice: trimmed })
    }
  }

  function addExtraDir(rawPath) {
    const clean = String(rawPath ?? extraDirInput).trim()
    const latest = Array.isArray(extraDirsRef.current) ? extraDirsRef.current : []
    if (!clean || latest.includes(clean) || latest.length >= MAX_EXTRA_DIRS) return
    const nextDirs = [...latest, clean]
    extraDirsRef.current = nextDirs
    setExtraDirs(nextDirs)
    if (rawPath === undefined) setExtraDirInput('')
    void savePatch({ extra_dirs: nextDirs })
  }

  const validMembers = members.length >= 2 && members.length <= 12
  const visibleDelegations = (Array.isArray(delegations) ? delegations : []).filter(
    item => item && item.visibility !== 'private' && item.privacyScoped !== true,
  )
  const activeDelegations = visibleDelegations.filter(
    item => item.stage !== 'stopped' && !SETTLED_DELEGATION_STATUSES.has(item.status),
  )
  const settledDelegations = visibleDelegations.filter(
    item => item.stage === 'stopped' || SETTLED_DELEGATION_STATUSES.has(item.status),
  )
  const shownSettledDelegations = showAllDelegations
    ? settledDelegations
    : settledDelegations.slice(0, DEFAULT_SETTLED_DELEGATIONS)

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

  const clusterBots = members.slice(0, MAX_CLUSTER_AVATARS).map(id => botById.get(id)).filter(Boolean)
  const drawerSummary = t('groupDrawerSummary', {
    count: members.length,
    mode: replyMode === 'admin' ? t('replyModeAdmin') : t('replyModeEveryone'),
  })

  const stickyHeader = <PanelStickyHeader key={roomKey} className="omx-room-drawer-sticky">
    {!isNarrow && (
      <div className="omx-room-drawer-head">
        <div className="omx-room-drawer-identity">
          {clusterBots.length > 0 && (
            <div className="omx-drawer-avatar-cluster" aria-hidden="true">
              {clusterBots.map(member => (
                <span key={member.id} className="omx-drawer-avatar-item">
                  <BotAvatar bot={member} size={24} />
                </span>
              ))}
            </div>
          )}
          <div className="omx-room-drawer-title-wrap">
            <h2 className="omx-room-drawer-title">{room.name || t('groupDrawerTitle')}</h2>
            <span className="omx-room-drawer-summary">{drawerSummary}</span>
          </div>
        </div>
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
    )}
    {isNarrow && (
      <div className="omx-room-drawer-sheet-meta">
        {clusterBots.length > 0 && (
          <div className="omx-drawer-avatar-cluster" aria-hidden="true">
            {clusterBots.map(member => (
              <span key={member.id} className="omx-drawer-avatar-item">
                <BotAvatar bot={member} size={22} />
              </span>
            ))}
          </div>
        )}
        <span className="omx-room-drawer-summary">{drawerSummary}</span>
      </div>
    )}
    <div className="omx-bot-tabs-wrap">
      <Tabs
        className="omx-bot-tabs"
        size="sm"
        variant="underline"
        items={tabItems}
        activeId={activeTab}
        onChange={id => onTabChange?.(id)}
      />
    </div>
  </PanelStickyHeader>

  const drawerContent = <div className="omx-room-drawer-content">
    {actionError && <p className="omx-task-error" role="alert">{t(errorKey(actionError))}</p>}

    {activeTab === 'settings' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('groupTabSettings')}>
      {typeof botsClient?.readTeamReadiness === 'function' && (
        <InsetGroup
          title={t('teamReadinessTitle')}
          className="omx-room-readiness-card"
          action={
            <Button
              type="button"
              size="xs"
              variant="outline"
              loading={readinessBusy}
              disabled={readOnly || readinessBusy || !botsClient?.checkTeamReadiness}
              onClick={() => {
                const targetRoomId = room.id
                const seq = ++readinessMutSeqRef.current
                readinessFetchSeqRef.current += 1
                readinessMutInFlightRef.current += 1
                setReadinessBusy(true)
                setReadinessError('')
                void Promise.resolve(botsClient.checkTeamReadiness(targetRoomId))
                  .then(next => {
                    if (mountedRef.current && roomIdRef.current === targetRoomId && readinessMutSeqRef.current === seq && next) {
                      setReadiness(next)
                    }
                  })
                  .catch(err => {
                    if (mountedRef.current && roomIdRef.current === targetRoomId && readinessMutSeqRef.current === seq) {
                      setReadinessError(t(errorKey(err?.code ?? 'internal')))
                    }
                  })
                  .finally(() => {
                    if (roomIdRef.current === targetRoomId) {
                      readinessMutInFlightRef.current = Math.max(0, readinessMutInFlightRef.current - 1)
                    }
                    if (mountedRef.current && roomIdRef.current === targetRoomId && readinessMutSeqRef.current === seq) {
                      setReadinessBusy(false)
                    }
                  })
              }}
            >
              {readinessBusy ? t('teamReadinessChecking') : t('teamReadinessRecheck')}
            </Button>
          }
        >
          <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
            {readinessError && <p className="omx-task-error" role="alert">{readinessError}</p>}
            {readiness && (
              <div className="omx-readiness-body">
                <div className="omx-readiness-pills">
                  <Badge size="sm" variant={readiness.created?.status === 'ready' ? 'success' : 'warning'}>
                    {readiness.created?.status === 'ready' ? t('teamReadinessCreatedOk') : t('teamReadinessCreatedIncomplete')}
                  </Badge>
                  <Badge
                    size="sm"
                    variant={readiness.env_ready?.status === 'ready' ? 'success' : (readiness.env_ready?.status === 'failed' ? 'error' : 'warning')}
                  >
                    {readiness.env_ready?.status === 'ready'
                      ? t('teamReadinessEnvReady')
                      : (readiness.env_ready?.status === 'failed' ? t('teamReadinessEnvFailed') : t('teamReadinessEnvUnchecked'))}
                  </Badge>
                  <Badge size="sm" variant={readiness.workflow_verified?.status === 'verified' ? 'success' : 'neutral'}>
                    {readiness.workflow_verified?.status === 'verified' ? t('teamReadinessWorkflowVerified') : t('teamReadinessWorkflowPending')}
                  </Badge>
                </div>
                <div className="omx-readiness-details">
                  <span className="omx-bot-caption">{t('teamReadinessMembersLine', { count: readiness.created?.memberCount ?? members.length })}</span>
                  <span className="omx-bot-caption">{t('teamReadinessDirsLine', { count: readiness.env_ready?.checkedDirCount ?? 0, issues: readiness.env_ready?.directoryIssues?.length ?? 0 })}</span>
                  <span className="omx-bot-caption">{t('teamReadinessSkillsLine', { count: readiness.env_ready?.skillCount ?? 0, warnings: readiness.env_ready?.skillWarningCount ?? 0 })}</span>
                  {readiness.env_ready?.reason === 'no-env-profile-bound' && (
                    <span className="omx-bot-caption">{t('teamReadinessNoEnvProfile')}</span>
                  )}
                  <span className="omx-bot-caption">{t('teamReadinessWorkCountLine', { count: readiness.workflow_verified?.completedWorkCount ?? 0 })}</span>
                </div>
                {typeof botsClient?.recordTeamVerification === 'function' && (
                  <div className="omx-readiness-verify">
                    <Button type="button" size="xs" variant="ghost" disabled={readOnly} onClick={() => setVerifyOpen(prev => !prev)}>
                      {t('teamReadinessVerifyToggle')}
                    </Button>
                    {verifyOpen && (
                      <form
                        className="omx-bot-form"
                        onSubmit={event => {
                          event.preventDefault()
                          if (!verifySummary.trim() || !verifyEvidence.trim()) return
                          const targetRoomId = room.id
                          const seq = ++readinessMutSeqRef.current
                          readinessFetchSeqRef.current += 1
                          readinessMutInFlightRef.current += 1
                          setReadinessBusy(true)
                          setReadinessError('')
                          void Promise.resolve(botsClient.recordTeamVerification(targetRoomId, {
                            kind: verifyKind,
                            summary: verifySummary.trim(),
                            evidence: verifyEvidence.trim(),
                          })).then(next => {
                            if (mountedRef.current && roomIdRef.current === targetRoomId && readinessMutSeqRef.current === seq && next) {
                              setReadiness(next)
                              setVerifyOpen(false)
                              setVerifySummary('')
                              setVerifyEvidence('')
                            }
                          }).catch(err => {
                            if (mountedRef.current && roomIdRef.current === targetRoomId && readinessMutSeqRef.current === seq) {
                              setReadinessError(t(errorKey(err?.code ?? 'internal')))
                            }
                          }).finally(() => {
                            if (roomIdRef.current === targetRoomId) {
                              readinessMutInFlightRef.current = Math.max(0, readinessMutInFlightRef.current - 1)
                            }
                            if (mountedRef.current && roomIdRef.current === targetRoomId && readinessMutSeqRef.current === seq) {
                              setReadinessBusy(false)
                            }
                          })
                        }}
                      >
                        <DropdownSelect
                          aria-label={t('teamReadinessVerifyKind')}
                          value={verifyKind}
                          options={[
                            { value: 'handoff', label: t('teamReadinessVerifyKindHandoff') },
                            { value: 'end_to_end', label: t('teamReadinessVerifyKindE2E') },
                            { value: 'publish', label: t('teamReadinessVerifyKindPublish') },
                            { value: 'custom', label: t('teamReadinessVerifyKindCustom') },
                          ]}
                          disabled={readOnly || readinessBusy}
                          onChange={setVerifyKind}
                        />
                        <InputField
                          placeholder={t('teamReadinessVerifySummary')}
                          value={verifySummary}
                          required
                          disabled={readOnly || readinessBusy}
                          onChange={e => setVerifySummary(e.target.value)}
                        />
                        <InputField
                          placeholder={t('teamReadinessVerifyEvidence')}
                          value={verifyEvidence}
                          required
                          disabled={readOnly || readinessBusy}
                          onChange={e => setVerifyEvidence(e.target.value)}
                        />
                        <div className="omx-task-actions">
                          <Button type="button" size="xs" variant="outline" disabled={readinessBusy} onClick={() => setVerifyOpen(false)}>
                            {t('cancel')}
                          </Button>
                          <Button type="submit" size="xs" variant="primary" disabled={readOnly || readinessBusy || !verifySummary.trim() || !verifyEvidence.trim()}>
                            {t('teamReadinessVerifySave')}
                          </Button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </InsetGroup>
      )}
      <InsetGroup
        title={t('goalLabel')}
        className="omx-room-goal-card"
        action={goal && (
          <div className="omx-task-meta">
            <Badge size="sm" variant={goalStatusMeta(goal.status).variant}>
              {t(goalStatusMeta(goal.status).key)}
            </Badge>
            {goal.stages?.length > 0 && <Badge size="sm" variant="neutral">
              {t('goalStageProgress', {
                current: Math.min(Math.max((Number.isFinite(goal.current) ? goal.current : 0) + 1, 1), goal.stages.length),
                total: goal.stages.length,
              })}
            </Badge>}
          </div>
        )}
      >
        <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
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
      </InsetGroup>

      <InsetGroup title={t('groupSettingsGroupIdentity')}>
        <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
          <InputField
            label={t('groupName')}
            required
            maxLength={60}
            value={name}
            disabled={readOnly}
            onChange={event => setName(event.target.value)}
            onBlur={commitGroupName}
            onKeyDown={event => {
              if (isImeComposing(event)) return
              if (event.key === 'Enter') {
                event.preventDefault()
                commitGroupName()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                skipBlurCommitRef.current = 'name'
                setName(room.name ?? '')
                event.currentTarget?.blur?.()
              }
            }}
          />
        </div>

        <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
          <div className="omx-bot-field">
            <span className="omx-bot-field-label">{t('groupMembers')}</span>
            <div className="omx-group-member-grid" role="group" aria-label={t('groupMembers')}>
              {eligibleBots.map(bot => {
                const checked = members.includes(bot.id)
                return <label key={bot.id} className="omx-group-member-option" data-checked={checked || undefined}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={readOnly}
                    onChange={() => toggleMember(bot.id)}
                  />
                  <BotAvatar bot={bot} size={16} />
                  <span className="omx-bot-row-name">{bot.name}</span>
                </label>
              })}
            </div>
            <span className="omx-bot-caption">{t('groupMembersHint', { count: members.length })}</span>
            {!validMembers && <p className="omx-task-error" role="alert">{t('groupMembersMinError')}</p>}
          </div>
        </div>
      </InsetGroup>

      <InsetGroup title={t('groupSettingsGroupPolicy')}>
        <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
          <div className="omx-bot-field">
            <label className="omx-bot-field-label" htmlFor={replyModeId}>{t('replyMode')}</label>
            <DropdownSelect
              id={replyModeId}
              aria-label={t('replyMode')}
              value={replyMode}
              options={replyModeOptions}
              onChange={next => {
                setReplyMode(next)
                void savePatch({ reply_mode: next })
              }}
              disabled={readOnly}
            />
          </div>
        </div>

        <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
          <div className="omx-bot-field">
            <label className="omx-bot-field-label" htmlFor={adminId}>{t('groupAdmin')}</label>
            <DropdownSelect
              id={adminId}
              aria-label={t('groupAdmin')}
              value={admin}
              options={adminOptions}
              onChange={next => {
                setAdmin(next)
                void savePatch({ admin: next || null })
              }}
              disabled={readOnly}
            />
          </div>
        </div>

        <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
          <div className="omx-bot-field">
            <label className="omx-bot-field-label" htmlFor={permissionId}>{t('permission')}</label>
            <PermissionPicker
              id={permissionId}
              aria-label={t('permission')}
              value={permission}
              permissionsCatalog={catalogs.permissions}
              includeDefault
              showResolvedDefault={false}
              disabled={readOnly}
              t={t}
              onChange={next => {
                setPermission(next)
                void savePatch({ permission: next || null })
              }}
            />
          </div>
        </div>

        <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
          <div className="omx-bot-field">
            <label className="omx-bot-field-label" htmlFor={sectionFieldId}>{t('section')}</label>
            <DropdownSelect
              id={sectionFieldId}
              aria-label={t('section')}
              value={sectionId}
              options={sectionOptions}
              onChange={next => {
                setSectionId(next)
                void savePatch({ sectionId: next || null })
              }}
              disabled={readOnly}
            />
          </div>
        </div>
      </InsetGroup>

      <InsetGroup title={t('groupSettingsGroupWorkspace')}>
        <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
          <div className="omx-bot-dir-add">
            <div className="omx-bot-dir-input">
              <InputField
                label={t('groupDir')}
                placeholder={t('workDirPlaceholder')}
                value={workDir}
                disabled={readOnly}
                onChange={event => setWorkDir(event.target.value)}
                onBlur={commitGroupWorkDir}
                onKeyDown={event => {
                  if (isImeComposing(event)) return
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    commitGroupWorkDir()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    skipBlurCommitRef.current = 'workDir'
                    setWorkDir(room.workDir ?? '')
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
                disabled={readOnly}
                onClick={() => {
                  const targetRoomId = room.id
                  void requestFilePicker(
                    { kind: 'directory', multiple: false, prompt: t('groupDir') },
                    async () => ({ ok: false, status: 503, body: { path: null } }),
                  ).then(res => {
                    if (!mountedRef.current || roomIdRef.current !== targetRoomId) return
                    if (res?.ok && res.body?.path) {
                      setWorkDir(res.body.path)
                      void savePatch({ work_dir: res.body.path })
                    }
                  }).catch(err => {
                    console.debug?.('omnimux-bots: group file picker skipped', err?.code ?? err?.message)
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
            {extraDirs.length > 0 && <div className="omx-bot-dir-list">
              {extraDirs.map(dir => <div key={dir} className="omx-bot-dir-chip">
                <span className="omx-bot-dir-path" title={dir}>{dir}</span>
                <IconButton
                  size="xs"
                  variant="ghost"
                  aria-label={t('removeDir', { path: dir })}
                  disabled={readOnly}
                  onClick={() => {
                    const nextDirs = extraDirs.filter(item => item !== dir)
                    setExtraDirs(nextDirs)
                    void savePatch({ extra_dirs: nextDirs })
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
                  disabled={readOnly || extraDirs.length >= MAX_EXTRA_DIRS}
                  onChange={event => setExtraDirInput(event.target.value)}
                  onKeyDown={event => {
                    if (!isImeComposing(event) && event.key === 'Enter') {
                      event.preventDefault()
                      addExtraDir()
                    }
                  }}
                />
              </div>
              {hasDesktopFilePicker() && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={readOnly || extraDirs.length >= MAX_EXTRA_DIRS}
                  onClick={() => {
                    const targetRoomId = room.id
                    void requestFilePicker(
                      { kind: 'directory', multiple: false, prompt: t('extraDirs') },
                      async () => ({ ok: false, status: 503, body: { path: null } }),
                    ).then(res => {
                      if (!mountedRef.current || roomIdRef.current !== targetRoomId) return
                      if (res?.ok && res.body?.path) addExtraDir(res.body.path)
                    }).catch(err => {
                      console.debug?.('omnimux-bots: group file picker skipped', err?.code ?? err?.message)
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
                disabled={readOnly || !extraDirInput.trim() || extraDirs.length >= MAX_EXTRA_DIRS}
                onClick={() => addExtraDir()}
              >
                {t('addDir')}
              </Button>
            </div>
          </div>
        </div>

        <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
          <div className="omx-bot-field">
            <div className="omx-bot-skill-head">
              <span className="omx-bot-field-label">{t('envProfileField')}</span>
              {envProfileId && typeof botsClient?.checkEnvProfile === 'function' && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  loading={envCheckBusy}
                  disabled={readOnly || envCheckBusy}
                  onClick={() => {
                    const targetRoomId = room.id
                    const checkSeq = ++envCheckSeqRef.current
                    setEnvCheckBusy(true)
                    setEnvCheckError('')
                    void Promise.resolve(botsClient.checkEnvProfile(envProfileId))
                      .catch(err => {
                        if (!mountedRef.current || roomIdRef.current !== targetRoomId || envCheckSeqRef.current !== checkSeq) return
                        setEnvCheckError(t(errorKey(err?.code ?? 'internal')))
                      })
                      .finally(() => {
                        if (!mountedRef.current || roomIdRef.current !== targetRoomId || envCheckSeqRef.current !== checkSeq) return
                        setEnvCheckBusy(false)
                      })
                  }}
                >
                  {envCheckBusy ? t('envProfileChecking') : t('envProfileCheck')}
                </Button>
              )}
            </div>
            <DropdownSelect
              aria-label={t('envProfileField')}
              value={envProfileId}
              options={envProfileOptions}
              disabled={readOnly}
              onChange={next => {
                envCheckSeqRef.current += 1
                setEnvCheckBusy(false)
                setEnvProfileId(next)
                setEnvCheckError('')
                void savePatch({ env_profile: next || null })
              }}
            />
            {envCheckError && <div className="omx-bot-skill-error" role="alert">{envCheckError}</div>}
            {boundEnvProfile && <EnvProbeReadout lastCheck={boundEnvProfile.lastCheck} t={t} />}
          </div>
        </div>

        <div className="omx-inset-row omx-inset-row-stack" data-inset-row="true">
          <div className="omx-bot-field">
            <label className="omx-bot-field-label" htmlFor={noticeFieldId}>{t('groupNotice')}</label>
            <textarea
              id={noticeFieldId}
              value={notice}
              maxLength={2000}
              placeholder={t('groupNoticePlaceholder')}
              disabled={readOnly}
              onChange={event => setNotice(event.target.value)}
              onBlur={commitGroupNotice}
              onKeyDown={event => {
                if (isImeComposing(event)) return
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                  event.preventDefault()
                  commitGroupNotice()
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  skipBlurCommitRef.current = 'notice'
                  setNotice(room.notice ?? '')
                  event.currentTarget?.blur?.()
                }
              }}
            />
          </div>
        </div>
      </InsetGroup>

      <InsetGroup title={t('settingsGroupDanger')} className="omx-inset-group-danger">
        <div className="omx-bot-danger-zone omx-inset-row" data-inset-row="true">
          <Button
            type="button"
            size="sm"
            variant="danger"
            disabled={readOnly || busyKey !== undefined}
            onClick={() => setConfirmDelete(true)}
          >
            {t('deleteGroup')}
          </Button>
        </div>
      </InsetGroup>
    </div>}

    {activeTab === 'tasks' && <div className="omx-bot-tab-panel" role="tabpanel" aria-label={t('groupTabTasks')}>
      {visibleDelegations.length > 0 && <PanelSection
        key={`${roomKey}:delegations`}
        title={t('groupDelegationsTitle')}
        count={visibleDelegations.length}
        collapsible
        defaultOpen
        className="omx-room-delegations-card"
      >
        {[...activeDelegations, ...shownSettledDelegations].map(item => {
          const isSettled = item.stage === 'stopped' || SETTLED_DELEGATION_STATUSES.has(item.status)
          const isPaused = item.stage === 'paused' || item.status === 'paused'
          const causeKey = cancelCauseLabelKey(item.cancelCause)
          const fromLabel = item.fromName ?? (item.fromBotId ? (botNameById.get(item.fromBotId) ?? item.fromBotId) : '')
          const toLabel = item.toName ?? (item.toBotId ? (botNameById.get(item.toBotId) ?? item.toBotId) : '')
          const routeLabel = [fromLabel, toLabel].filter(Boolean).join(' → ')
          const statusVariant = isPaused ? 'warning' : (isSettled ? 'neutral' : 'brand')
          const statusLabel = isPaused
            ? t('pauseReasonPaused')
            : (isSettled
                ? (item.status === 'done'
                    ? t('taskStatusDone')
                    : (item.status === 'failed' ? t('failed') : t('stopped')))
                : t(workStatusLabelKey(item.status)))
          return <div key={item.workId ?? item.id} className="omx-room-delegation-row" data-settled={isSettled ? 'true' : undefined}>
            <div className="omx-task-meta">
              {item.ref && <Badge size="sm" variant="neutral">{`#${item.ref}`}</Badge>}
              {routeLabel && <span className="omx-task-name">{routeLabel}</span>}
              <Badge size="sm" variant={statusVariant}>{statusLabel}</Badge>
              {causeKey && <Badge size="sm" variant="neutral">{t(causeKey)}</Badge>}
            </div>
            {(item.title || item.goal) && <p className="omx-task-desc">{item.title || item.goal}</p>}
            {item.sessionId && typeof openSession === 'function' && (
              <div className="omx-task-actions">
                <Button size="xs" variant="ghost" onClick={() => openSession(item.sessionId, { details: true })}>
                  {t('openTaskSession')}
                </Button>
              </div>
            )}
          </div>
        })}
        {settledDelegations.length > DEFAULT_SETTLED_DELEGATIONS && (
          <div className="omx-task-actions">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setShowAllDelegations(prev => !prev)}
            >
              {showAllDelegations
                ? t('groupDelegationsShowLess')
                : t('groupDelegationsShowAll', { count: settledDelegations.length })}
            </Button>
          </div>
        )}
      </PanelSection>}

      {openTasks.length > 0 && <PanelSection key={`${roomKey}:open`} title={t('openTasksSection')} count={openTasks.length} collapsible defaultOpen>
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
              {armedCancelTaskId === task.id ? (
                <>
                  <Button
                    size="xs"
                    variant="danger"
                    disabled={readOnly || busyKey !== undefined}
                    loading={busyKey === `task-cancel:${task.id}`}
                    onClick={() => {
                      clearArmedCancel()
                      void runGuarded(`task-cancel:${task.id}`, () => botsClient.applyGroupTask(room.id, {
                        action: 'cancel',
                        id: task.id,
                        bot: task.botId,
                      }))
                    }}
                  >
                    {t('taskCancelConfirm')}
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busyKey !== undefined}
                    onClick={clearArmedCancel}
                  >
                    {t('cancel')}
                  </Button>
                </>
              ) : (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={readOnly || busyKey !== undefined}
                  loading={busyKey === `task-cancel:${task.id}`}
                  onClick={() => armTaskCancel(task.id)}
                >
                  {t('taskCancel')}
                </Button>
              )}
            </div>
          </div>
        })}
      </PanelSection>}

      {pastTasks.length > 0 && <PanelSection key={`${roomKey}:past`} title={t('pastTasksSection')} count={pastTasks.length} collapsible defaultOpen={pastTasks.length <= DEFAULT_SETTLED_DELEGATIONS}>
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
      </PanelSection>}

      {rawTasks.length === 0 && visibleDelegations.length === 0 && <EmptyState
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
      title={room.name || t('groupDrawerTitle')}
      closeLabel={t('close')}
      className="omx-room-drawer-sheet"
    >
      {stickyHeader}
      {drawerContent}
    </Drawer>
  }

  return <aside className="omx-room-drawer" aria-label={t('groupDrawerTitle')}>
    {stickyHeader}
    {drawerContent}
  </aside>
}
