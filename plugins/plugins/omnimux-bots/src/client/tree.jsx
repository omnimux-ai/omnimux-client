import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Badge, Button, ConfirmModal, IconButton, IconEditOutline16, IconTrashOutline16, createPortalSafe } from 'dsh-ui-kit'
import {
  IconAgentPresetOutlineRegular, IconChecklistOutlineRegular,
  IconChevronDownOutlineRegular, IconChevronRightOutlineRegular,
  IconInfoOutlineRegular, IconNewChatOutlineRegular, IconPlusOutlineRegular,
  IconProjectAddOutlineRegular, IconSettingsOutlineRegular,
  IconUsersOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { BotAvatar } from './avatar-art.jsx'
import { AttentionInbox } from './AttentionInbox.jsx'
import { BotFormModal, CommandError, CreateDialog, GroupFormModal, SectionFormModal, useBotCommand } from './commands.jsx'
import { TeamSettingsDialog } from './TeamSettingsDialog.jsx'
import { createBotsScrollWheelHandler, formatGroupSubtitle, orderUnifiedSidebarEntries } from './sidebar-order.js'
import { activeSpeakersForRoom, approvalsForRoom, attentionItems, pausedWorksForRoom } from './store.js'

const EMPTY_SUB = () => () => {}
const EMPTY_PANEL = { activePanelId: null }

export const SIDEBAR_AVATAR_SIZE = 32
export const SIDEBAR_GROUP_MEMBER_AVATAR_SIZE = 20

function useResolvedPanelId(usePanelInfo, panelBridge) {
  const bridged = useSyncExternalStore(
    panelBridge?.subscribe ?? EMPTY_SUB,
    panelBridge?.getSnapshot ?? (() => EMPTY_PANEL),
  )
  const hookFn = typeof usePanelInfo === 'function' ? usePanelInfo : undefined
  const fromHook = hookFn ? hookFn(state => state?.activePanelId) : undefined
  return hookFn ? (fromHook ?? null) : (bridged?.activePanelId ?? null)
}

export function taskStatus(task, native) {
  if (task?.status === 'done') return 'done'
  if (task?.status === 'failed') return 'failed'
  if (task?.status === 'stopped') return 'stopped'
  if (native?.pendingInteraction || task?.status === 'waiting_approval') return 'waitingApproval'
  if (native?.running || task?.status === 'running') return 'running'
  if (native?.completionFailed) return 'failed'
  return 'waiting'
}

export function botStatus(native) {
  if (native?.pendingInteraction) return 'waitingApproval'
  if (native?.running) return 'running'
  if (native?.completionFailed) return 'failed'
  return 'idle'
}

export function formatCompactRelativeTime(ts, t) {
  if (!Number.isFinite(ts) || ts <= 0) return ''
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60_000))
  if (diffMin < 1) return t('sidebarJustNow')
  if (diffMin < 60) return t('sidebarMinsAgo', { count: diffMin })
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return t('sidebarHoursAgo', { count: diffHour })
  return t('sidebarDaysAgo', { count: Math.floor(diffHour / 24) })
}

export function SessionRow({
  sessionId, selected, openSession, label, icon: Icon, leading, badge, state, subtitle, urgent = false, timeLabel, rowKind, botId, roomId, t,
}) {
  const useRowBody = Boolean(subtitle || timeLabel || rowKind === 'bot' || rowKind === 'group')
  const isSelected = selected !== undefined && sessionId === selected
  return <button /* exempt-ui01: sidebar tree row matches native workspace row geometry with dsw tokens */ type="button" className="omx-bot-session" title={label}
    data-row-kind={rowKind || undefined}
    data-bot-id={botId || undefined}
    data-room-id={roomId || undefined}
    aria-current={isSelected ? 'page' : undefined} onClick={() => openSession(sessionId)}>
    {leading ?? (Icon ? <Icon size={14} aria-hidden="true" /> : null)}
    {useRowBody ? (
      <span className="omx-bot-row-body">
        <span className="omx-bot-row-top">
          <span className="omx-bot-row-name">{label}</span>
          {badge}
          {timeLabel && <span className="omx-bot-row-time">{timeLabel}</span>}
        </span>
        {subtitle && <span className="omx-bot-row-sub" data-urgent={urgent ? 'true' : undefined}>{subtitle}</span>}
      </span>
    ) : (
      <>
        <span className="omx-bot-row-name">{label}</span>
        {badge}
      </>
    )}
    {state && state !== 'waiting' && <span className="omx-bot-status-dot" data-state={state} role="img" aria-label={t(state)} title={t(state)} />}
  </button>
}

function GroupAvatarCluster({ memberBots }) {
  if (memberBots.length >= 2) {
    return (
      <span className="omx-group-avatar-cluster" aria-hidden="true">
        <BotAvatar bot={memberBots[1]} size={SIDEBAR_GROUP_MEMBER_AVATAR_SIZE} className="omx-group-avatar-back" />
        <BotAvatar bot={memberBots[0]} size={SIDEBAR_GROUP_MEMBER_AVATAR_SIZE} className="omx-group-avatar-front" />
      </span>
    )
  }
  if (memberBots.length === 1) {
    return <BotAvatar bot={memberBots[0]} size={SIDEBAR_AVATAR_SIZE} />
  }
  return <span className="omx-group-avatar-fallback" aria-hidden="true"><IconUsersOutlineRegular size={20} /></span>
}

function GroupRow({ room, roomRow, botsById, snapshot, isCurrentRoom, openRoom, t }) {
  const speakers = activeSpeakersForRoom(snapshot, room.id)
  const roomApprovals = approvalsForRoom(snapshot, room.id)
  const roomPaused = pausedWorksForRoom(snapshot, room.id)
  const urgentCount = roomApprovals.length + roomPaused.length
  const roomState = urgentCount > 0
    ? 'waitingApproval'
    : (speakers.length > 0 ? 'running' : 'idle')
  const { subtitle, urgent } = formatGroupSubtitle({
    room,
    roomRow,
    botsById,
    speakers,
    urgentCount,
    t,
  })
  const lastTs = roomRow?.lastRow?.ts ?? roomRow?.lastRow?.at ?? roomRow?.createdAt ?? room.createdAt
  const timeLabel = formatCompactRelativeTime(lastTs, t)
  const memberBots = (room.members ?? []).map(id => botsById.get(id)).filter(Boolean)

  return <div className="omx-bot-line omx-group-line" data-row-kind="group" data-room-id={room.id}>
    <span className="omx-bot-chevron-spacer" aria-hidden="true" />
    <SessionRow
      sessionId={room.id}
      selected={isCurrentRoom ? room.id : undefined}
      openSession={() => openRoom?.(room.id)}
      leading={<GroupAvatarCluster memberBots={memberBots} />}
      label={room.name}
      badge={<Badge size="sm" variant="neutral">{room.members?.length ?? 0}</Badge>}
      state={roomState === 'idle' ? undefined : roomState}
      subtitle={subtitle}
      urgent={urgent}
      timeLabel={timeLabel}
      rowKind="group"
      roomId={room.id}
      t={t}
    />
  </div>
}

function computeCreateMenuPosition(triggerEl) {
  const width = 156
  const rect = triggerEl?.getBoundingClientRect?.()
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    return { top: 64, left: 16 }
  }
  const top = Math.max(8, Math.min(rect.bottom + 4, vh - 96))
  const left = Math.max(8, Math.min(rect.right - width, vw - width - 8))
  return { top, left }
}

function BotRow({ bot, isMain, readOnly = false, selected, t, createTask, openSession, statuses, approvals = [], pausedWorks = [], activity }) {
  const ownsSelection = bot.sessionId === selected || (bot.tasks ?? []).some(task => task.sessionId === selected
    || (task.segments ?? []).some(part => part.sessionId === selected))
  const [expanded, setExpanded] = useState()
  const open = expanded ?? ownsSelection
  const childrenId = useId()
  const Chevron = open ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular
  const approvalHits = approvals.filter(a => a.botId === bot.id).length
    + pausedWorks.filter(p => p.from === bot.id || p.to === bot.id).length
  const nativeBotStatus = botStatus(statuses?.get?.(bot.sessionId))
  const urgentCount = Math.max(activity?.pendingApprovalCount ?? 0, approvalHits)
  const hasUrgent = nativeBotStatus === 'waitingApproval' || urgentCount > 0
  const displayUrgent = urgentCount > 0 ? urgentCount : (hasUrgent ? 1 : 0)
  const taskRunningCount = (bot.tasks ?? []).filter(task => task.status === 'running').length
  const runningCount = Math.max(
    activity?.runningTaskCount ?? 0,
    taskRunningCount + (nativeBotStatus === 'running' ? 1 : 0),
  )
  // Attention priority: waitingApproval > running > failed > idle (never mask pending approvals behind running/failed).
  const liveStatus = hasUrgent
    ? 'waitingApproval'
    : ((nativeBotStatus === 'running' || runningCount > 0) ? 'running' : nativeBotStatus)

  const subtitle = hasUrgent
    ? t('sidebarPendingCount', { count: displayUrgent })
    : (liveStatus === 'running'
        ? (runningCount > 1 ? t('sidebarRunningTasks', { count: runningCount }) : t('running'))
        : (activity?.lastMessagePreview || bot.role || ''))
  const timeLabel = formatCompactRelativeTime(activity?.lastActivityAt, t)

  const avatar = <BotAvatar bot={bot} size={SIDEBAR_AVATAR_SIZE} />
  const mainBadge = isMain
    ? <Badge variant="brand" size="sm" className="omx-bot-main-badge">{t('mainBotBadge')}</Badge>
    : null
  const privateBadge = bot.private === true
    ? <Badge variant="warning" size="sm" className="omx-bot-private-badge">{t('privacyBadge')}</Badge>
    : null
  const rowBadges = (mainBadge || privateBadge) ? <>{mainBadge}{privateBadge}</> : null

  return <div data-row-kind="bot" data-bot-id={bot.id}>
    <div className="omx-bot-line">
      <IconButton size="xs" variant="ghost" title={t(open ? 'collapse' : 'expand', { name: bot.name })}
        aria-label={t(open ? 'collapse' : 'expand', { name: bot.name })}
        aria-expanded={open} aria-controls={childrenId} onClick={() => setExpanded(!open)}><Chevron size={12} /></IconButton>
      <SessionRow
        sessionId={bot.sessionId}
        selected={selected}
        openSession={openSession}
        leading={avatar}
        label={bot.name}
        badge={rowBadges}
        state={liveStatus}
        subtitle={subtitle}
        urgent={hasUrgent}
        timeLabel={timeLabel}
        rowKind="bot"
        botId={bot.id}
        t={t}
      />
      <IconButton size="xs" variant="ghost" className="omx-bot-hover-action" title={t('createTask')} aria-label={t('createTask')}
        disabled={readOnly}
        onClick={() => createTask(() => setExpanded(true))}><IconPlusOutlineRegular size={14} /></IconButton>
    </div>
    <div id={childrenId} hidden={!open}>
      <div className="omx-bot-children">
        {(bot.tasks ?? []).filter(task => task.sessionId).map(task => {
          const hasApproval = approvals.some(a => a.taskId === task.id || a.sessionId === task.sessionId)
          const rawState = taskStatus(task, statuses?.get?.(task.sessionId))
          const state = hasApproval && rawState !== 'done' && rawState !== 'failed' && rawState !== 'stopped'
            ? 'waitingApproval'
            : rawState
          return <SessionRow key={task.id} sessionId={task.sessionId} selected={selected}
            openSession={openSession} icon={IconChecklistOutlineRegular} label={task.title} state={state} t={t} />
        })}
      </div>
    </div>
  </div>
}

export function BotTree({
  t,
  wide,
  expandSidebar,
  useBots,
  usePanelInfo,
  panelBridge,
  hooks,
  botsClient: botsClientProp,
  useSessions,
  useWorkspaces,
  useSessionStatus,
  run,
  refresh,
  openSession,
  openRoom,
  createGroup,
  readCatalogs,
}) {
  const botsClient = botsClientProp ?? hooks?.bots
  const resolvedCreateGroup = createGroup ?? botsClient?.createGroup
  const snapshot = useBots(state => state)
  const {
    phase, bots = [], mainBotIds = [], sections = [], rooms = [], roomRows = [], activeRoomId,
    privateArchives = [], readOnly = false, approvals = [], pausedWorks = [],
    botActivity = {}, prefs,
  } = snapshot
  const activePanelId = useResolvedPanelId(usePanelInfo, panelBridge ?? hooks?.panelInfo)
  const isRoomActive = activePanelId === 'omnimux-bots:room'
  const rawSelected = useSessions(state => state.ids.find(id => state.byId[id]?.retainedBy.mainView > 0))
  const selected = isRoomActive ? undefined : rawSelected
  const workspaces = useWorkspaces(state => state.items)
  const statuses = useSessionStatus(state => state)
  const [expanded, setExpanded] = useState(true)
  const [form, setForm] = useState()
  const [deleteSectionTarget, setDeleteSectionTarget] = useState()
  const [collapsedMap, setCollapsedMap] = useState({})
  const [createMenuOpen, setCreateMenuOpen] = useState(false)
  const [createMenuPos, setCreateMenuPos] = useState({ top: 64, left: 16 })
  const [attentionOpen, setAttentionOpen] = useState(false)
  const createBtnRef = useRef(null)
  const createMenuRef = useRef(null)
  const attentionBtnRef = useRef(null)
  const botsScrollRef = useRef(null)
  const contentId = useId()
  const { busy: cmdBusy, error: cmdError, dismissError, submit } = useBotCommand(run)

  const visibleBots = useMemo(
    () => bots.filter(bot => bot.sessionId && !bot.hidden),
    [bots],
  )
  const botsById = useMemo(
    () => new Map(bots.map(bot => [bot.id, bot])),
    [bots],
  )
  const roomRowById = useMemo(
    () => new Map((roomRows ?? []).map(row => [row.id, row])),
    [roomRows],
  )
  const eligibleGroupBots = useMemo(
    () => bots.filter(bot => bot.private !== true),
    [bots],
  )
  const sortedSections = useMemo(
    () => [...sections].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    [sections],
  )
  const sectionIds = useMemo(
    () => new Set(sortedSections.map(sec => sec.id)),
    [sortedSections],
  )
  const ungroupedBots = useMemo(
    () => visibleBots.filter(bot => !bot.sectionId || !sectionIds.has(bot.sectionId)),
    [visibleBots, sectionIds],
  )
  const ungroupedRooms = useMemo(
    () => rooms.filter(room => !room.sectionId || !sectionIds.has(room.sectionId)),
    [rooms, sectionIds],
  )
  const ungroupedEntries = useMemo(
    () => orderUnifiedSidebarEntries({ bots: ungroupedBots, rooms: ungroupedRooms, mainBotIds }),
    [ungroupedBots, ungroupedRooms, mainBotIds],
  )
  const workspaceOptions = useMemo(
    () => workspaces.map(workspace => ({ value: workspace.workspaceId, label: workspace.title })),
    [workspaces],
  )

  const attention = useMemo(
    () => attentionItems(snapshot),
    [snapshot],
  )

  useEffect(() => {
    if (!wide || readOnly || phase !== 'ready') {
      setCreateMenuOpen(false)
    }
    if (!wide || phase !== 'ready') {
      setAttentionOpen(false)
    }
  }, [wide, readOnly, phase])

  useEffect(() => {
    if (!createMenuOpen) return undefined
    const firstEnabled = createMenuRef.current?.querySelector('[role="menuitem"]:not(:disabled)')
    firstEnabled?.focus?.()
    const handleKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setCreateMenuOpen(false)
        createBtnRef.current?.focus?.()
      }
    }
    const handleMouseDown = event => {
      const target = event?.target
      if (createMenuRef.current?.contains(target) || createBtnRef.current?.contains(target)) return
      setCreateMenuOpen(false)
    }
    const handleResize = () => {
      setCreateMenuPos(computeCreateMenuPosition(createBtnRef.current))
    }
    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('mousedown', handleMouseDown)
    window.addEventListener('resize', handleResize)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('mousedown', handleMouseDown)
      window.removeEventListener('resize', handleResize)
    }
  }, [createMenuOpen])

  useEffect(() => {
    const scroller = botsScrollRef.current
    if (!scroller) return undefined
    const handleNativeWheel = createBotsScrollWheelHandler(scroller)
    // Bind natively so stopPropagation runs before DSH scrollArea's bubble-phase wheel handoff listener.
    scroller.addEventListener('wheel', handleNativeWheel, { passive: true })
    return () => scroller.removeEventListener('wheel', handleNativeWheel)
  }, [wide])

  if (!wide) {
    const railUrgent = approvals.length + pausedWorks.length
    return <div className="omx-bot-rail">
      <IconButton size="sm" variant="ghost" aria-label={t('bots')} title={t('bots')} onClick={() => { setExpanded(true); expandSidebar() }}>
        <IconAgentPresetOutlineRegular size={16} />
      </IconButton>
      {railUrgent > 0 && (
        <span
          className="omx-bot-rail-urgent"
          role="img"
          aria-label={t('sidebarPendingCount', { count: railUrgent })}
          title={t('sidebarPendingCount', { count: railUrgent })}
        />
      )}
    </div>
  }

  const Chevron = expanded ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular
  const ready = phase === 'ready'
  const firstWorkspaceId = workspaces[0]?.workspaceId
  const canCreateGroup = ready && !readOnly && eligibleGroupBots.length >= 2 && typeof resolvedCreateGroup === 'function'
  const totalEntries = visibleBots.length + rooms.length
  const createMenuStyle = {
    '--omnimux-bots-popover-top': `${createMenuPos.top}px`,
    '--omnimux-bots-popover-left': `${createMenuPos.left}px`,
  }

  function handleToggleCreateMenu() {
    if (!createMenuOpen) {
      setCreateMenuPos(computeCreateMenuPosition(createBtnRef.current))
    }
    setCreateMenuOpen(prev => !prev)
  }

  function handleCreateMenuKeyDown(event) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const items = Array.from(createMenuRef.current?.querySelectorAll('[role="menuitem"]:not(:disabled)') ?? [])
    if (items.length === 0) return
    event.preventDefault()
    const currentIndex = items.indexOf(document.activeElement)
    const step = event.key === 'ArrowDown' ? 1 : -1
    const nextIndex = currentIndex === -1 ? 0 : (currentIndex + step + items.length) % items.length
    items[nextIndex]?.focus?.()
  }

  function handleCreateDefaultMain() {
    if (!firstWorkspaceId) return
    void submit({
      action: 'createBot',
      name: t('defaultMainName'),
      role: t('defaultMainRole'),
      instructions: t('defaultMainInstructions'),
      workspaceId: firstWorkspaceId,
      main: true,
    }, result => {
      if (result?.sessionId) openSession(result.sessionId)
    })
  }

  function toggleSection(sec, currentlyCollapsed) {
    const nextCollapsed = !currentlyCollapsed
    setCollapsedMap(prev => ({ ...prev, [sec.id]: nextCollapsed }))
    void Promise.resolve(run({ action: 'saveSection', id: sec.id, collapsed: nextCollapsed })).catch(err => {
      console.debug?.('omnimux-bots: section collapse fallback', err?.code ?? err?.message)
    })
  }

  function renderUnifiedEntry(entry) {
    if (entry.kind === 'group') {
      const room = entry.room
      const isCurrentRoom = isRoomActive && (activeRoomId ? activeRoomId === room.id : rooms[0]?.id === room.id)
      return <GroupRow
        key={`room:${room.id}`}
        room={room}
        roomRow={roomRowById.get(room.id)}
        botsById={botsById}
        snapshot={snapshot}
        isCurrentRoom={isCurrentRoom}
        openRoom={openRoom}
        t={t}
      />
    }
    const bot = entry.bot
    return <BotRow
      key={`bot:${bot.id}`}
      bot={bot}
      isMain={entry.isMain}
      readOnly={readOnly}
      selected={selected}
      t={t}
      statuses={statuses}
      approvals={approvals}
      pausedWorks={pausedWorks}
      activity={botActivity?.[bot.id]}
      openSession={openSession}
      createTask={onCreated => setForm({ kind: 'createTask', botId: bot.id, onCreated })}
    />
  }

  return <div className="omx-bots-tree-stack" data-omnimux-bots-collapsed={expanded ? 'false' : 'true'}>
    <section className="omx-bots-tree" aria-label={t('bots')}>
    <div className="omx-bot-line">
      <button /* exempt-ui01: sidebar section header matches native workspace row geometry with dsw tokens */ type="button" className="omx-bot-group" title={t(expanded ? 'collapse' : 'expand', { name: t('bots') })} aria-expanded={expanded} aria-controls={contentId} onClick={() => setExpanded(!expanded)}>
        <Chevron size={12} aria-hidden="true" />
        <span className="omx-bot-row-name">{t('bots')}</span>
        {totalEntries > 0 && <Badge size="sm" variant="neutral">{totalEntries}</Badge>}
      </button>
      {ready && attention.length > 0 && <Button
        ref={attentionBtnRef}
        size="xs"
        variant="secondary"
        className="omx-attention-pill"
        data-omx-attention-trigger="true"
        aria-haspopup="dialog"
        aria-expanded={attentionOpen}
        onClick={() => {
          setCreateMenuOpen(false)
          setAttentionOpen(prev => !prev)
        }}
      >
        <span>{t('attentionTitle')}</span>
        <Badge size="sm" variant="warning" count={attention.length} />
      </Button>}
      {ready && totalEntries > 0 && <IconButton variant="ghost" size="xs" title={t('createSection')} aria-label={t('createSection')}
        disabled={readOnly}
        onClick={() => { setExpanded(true); setForm({ kind: 'createSection' }) }}><IconProjectAddOutlineRegular size={14} /></IconButton>}
      <IconButton
        variant="ghost"
        size="xs"
        title={privateArchives.length > 0 ? `${t('teamSettings')} (${privateArchives.length})` : t('teamSettings')}
        aria-label={t('teamSettings')}
        disabled={!ready}
        onClick={() => setForm({ kind: 'teamSettings' })}
      >
        <IconSettingsOutlineRegular size={14} />
      </IconButton>
      {ready && privateArchives.length > 0 && (
        <Badge size="sm" variant="warning" className="omx-team-archives-badge">{privateArchives.length}</Badge>
      )}
      <IconButton
        ref={createBtnRef}
        variant="ghost"
        size="xs"
        title={t('createMenu')}
        aria-label={t('createMenu')}
        aria-haspopup="menu"
        aria-expanded={createMenuOpen}
        disabled={!ready || readOnly}
        onClick={handleToggleCreateMenu}
      >
        <IconPlusOutlineRegular size={14} />
      </IconButton>
    </div>

    <div ref={botsScrollRef} id={contentId} className="omx-bots-scroll" hidden={!expanded}>
      {phase === 'loading' && <p className="omx-bot-caption" role="status">{t('loading')}</p>}
      {phase === 'error' && <div className="omx-bot-line"><p className="omx-bot-caption" role="status">{t('unavailable')}</p>
        <Button size="xs" variant="ghost" onClick={refresh}>{t('retry')}</Button></div>}

      {ready && totalEntries === 0 && <div className="omx-bot-onboard-card">
        <p className="omx-bot-onboard-desc">{t('emptyHint')}</p>
        <div className="omx-bot-onboard-actions">
          <Button
            size="sm"
            variant="primary"
            disabled={!firstWorkspaceId || cmdBusy || readOnly}
            loading={cmdBusy}
            onClick={handleCreateDefaultMain}
          >
            {t('createDefaultMain')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={cmdBusy || readOnly}
            onClick={() => setForm({ kind: 'createBot' })}
          >
            {t('customCreate')}
          </Button>
        </div>
        {!firstWorkspaceId && <p className="omx-bot-caption">{t('needWorkspace')}</p>}
      </div>}

      {sortedSections.map(sec => {
        const secBots = visibleBots.filter(bot => bot.sectionId === sec.id)
        const secRooms = rooms.filter(room => room.sectionId === sec.id)
        const secEntries = orderUnifiedSidebarEntries({ bots: secBots, rooms: secRooms, mainBotIds })
        const isCollapsed = collapsedMap[sec.id] ?? Boolean(sec.collapsed)
        const SecChevron = isCollapsed ? IconChevronRightOutlineRegular : IconChevronDownOutlineRegular
        return <div key={sec.id} className="omx-bot-section-block">
          <div className="omx-bot-section-head">
            <button /* exempt-ui01: sidebar section header matches native workspace row geometry with dsw tokens */ type="button"
              className="omx-bot-section-toggle"
              aria-expanded={!isCollapsed}
              onClick={() => toggleSection(sec, isCollapsed)}
            >
              <SecChevron size={11} aria-hidden="true" />
              {sec.color && <span className="omx-bot-section-dot" data-color={sec.color} aria-hidden="true" />}
              <span className="omx-bot-row-name">{sec.name}</span>
              <span className="omx-bot-section-count">{secEntries.length}</span>
            </button>
            <div className="omx-bot-section-actions omx-bot-hover-action">
              <IconButton size="xs" variant="ghost" aria-label={t('renameSection')} title={t('renameSection')}
                disabled={readOnly}
                onClick={() => setForm({ kind: 'renameSection', section: sec })}>
                <IconEditOutline16 size={12} />
              </IconButton>
              <IconButton size="xs" variant="ghost" aria-label={t('deleteSection')} title={t('deleteSection')}
                disabled={readOnly}
                onClick={() => setDeleteSectionTarget(sec)}>
                <IconTrashOutline16 size={12} />
              </IconButton>
            </div>
          </div>
          <div hidden={isCollapsed}>
            {secEntries.map(renderUnifiedEntry)}
          </div>
        </div>
      })}

      {sortedSections.length > 0 && ungroupedEntries.length > 0 && (
        <div className="omx-bot-ungrouped-label">{t('ungrouped')}</div>
      )}

      {ungroupedEntries.map(renderUnifiedEntry)}
    </div>

    {createMenuOpen && createPortalSafe(
      <div
        ref={createMenuRef}
        className="omx-bot-create-menu"
        role="menu"
        aria-label={t('createMenu')}
        style={createMenuStyle}
        onKeyDown={handleCreateMenuKeyDown}
      >
        <Button
          size="sm"
          variant="ghost"
          role="menuitem"
          className="omx-bot-create-item"
          aria-label={t('createBot')}
          leadingIcon={<IconAgentPresetOutlineRegular size={14} />}
          disabled={!ready || readOnly}
          onClick={() => {
            setCreateMenuOpen(false)
            setExpanded(true)
            setForm({ kind: 'createBot' })
          }}
        >
          {t('createBot')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          role="menuitem"
          className="omx-bot-create-item"
          aria-label={t('createGroup')}
          title={eligibleGroupBots.length < 2 ? t('needTwoBotsForGroup') : t('createGroup')}
          leadingIcon={<IconUsersOutlineRegular size={14} />}
          disabled={!canCreateGroup}
          onClick={() => {
            setCreateMenuOpen(false)
            setExpanded(true)
            setForm({ kind: 'createGroup' })
          }}
        >
          {t('createGroup')}
        </Button>
      </div>,
    )}

    <AttentionInbox
      open={attentionOpen}
      onClose={() => setAttentionOpen(false)}
      triggerRef={attentionBtnRef}
      items={attention}
      botsById={botsById}
      readOnly={readOnly}
      botsClient={botsClient}
      openSession={openSession}
      openRoom={openRoom}
      t={t}
    />

    <CommandError t={t} code={cmdError} dismiss={dismissError} />

    {form?.kind === 'createBot' && <BotFormModal
      open
      mode="create"
      hasAnyBot={visibleBots.length > 0}
      bots={bots}
      rooms={rooms}
      workspaces={workspaceOptions}
      sections={sections}
      readCatalogs={readCatalogs}
      run={run}
      t={t}
      onClose={() => setForm(undefined)}
      onSaved={result => {
        setForm(undefined)
        if (result?.sessionId) openSession(result.sessionId)
      }}
    />}

    {form?.kind === 'createGroup' && <GroupFormModal
      open
      mode="create"
      bots={bots}
      workspaces={workspaces}
      sections={sections}
      readCatalogs={readCatalogs}
      createGroup={resolvedCreateGroup}
      t={t}
      onClose={() => setForm(undefined)}
      onSaved={created => {
        setForm(undefined)
        if (created?.id) openRoom?.(created.id)
      }}
    />}

    <TeamSettingsDialog
      open={form?.kind === 'teamSettings'}
      onClose={() => setForm(undefined)}
      privateArchives={privateArchives}
      bots={bots}
      prefs={prefs}
      botsClient={botsClient}
      readOnly={readOnly}
      t={t}
    />

    {form?.kind === 'createTask' && <CreateDialog
      target={form}
      t={t}
      run={run}
      onClose={() => setForm(undefined)}
      onCreated={({ sessionId }) => {
        form.onCreated?.()
        setForm(undefined)
        openSession(sessionId)
      }}
    />}

    {(form?.kind === 'createSection' || form?.kind === 'renameSection') && <SectionFormModal
      open
      mode={form.kind === 'renameSection' ? 'rename' : 'create'}
      section={form.section}
      run={run}
      t={t}
      onClose={() => setForm(undefined)}
      onSaved={() => setForm(undefined)}
    />}

    {deleteSectionTarget && <ConfirmModal
      open
      onClose={() => setDeleteSectionTarget(undefined)}
      title={t('deleteSectionTitle', { name: deleteSectionTarget.name })}
      message={t('deleteSectionConfirm')}
      confirmLabel={t('deleteSection')}
      cancelLabel={t('cancel')}
      confirmVariant="danger"
      confirmLoading={cmdBusy}
      onConfirm={() => {
        void submit({ action: 'deleteSection', id: deleteSectionTarget.id }, () => {
          setDeleteSectionTarget(undefined)
        })
      }}
    />}
  </section>
  </div>
}

export function BotDetailsAction({ t, sessionId, useBots, openDetails, revealPendingDetails }) {
  const owned = useBots(state => state.ownedSessionIds.includes(sessionId))
  useEffect(() => {
    if (owned) revealPendingDetails(sessionId)
  }, [owned, revealPendingDetails, sessionId])
  if (!owned) return null
  return <IconButton variant="ghost" size="sm" title={t('details')} aria-label={t('details')} onClick={openDetails}>
    <IconInfoOutlineRegular size={16} />
  </IconButton>
}

export const PART_ICON = IconNewChatOutlineRegular
