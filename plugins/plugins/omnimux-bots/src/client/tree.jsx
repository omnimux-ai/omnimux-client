import { useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react'
import { Badge, Button, ConfirmModal, IconButton, IconEditOutline16, IconTrashOutline16 } from 'dsh-ui-kit'
import {
  IconAgentPresetOutlineRegular, IconChecklistOutlineRegular,
  IconChevronDownOutlineRegular, IconChevronRightOutlineRegular,
  IconInfoOutlineRegular, IconNewChatOutlineRegular, IconPlusOutlineRegular,
  IconProjectAddOutlineRegular, IconSettingsOutlineRegular,
  IconUsersOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { BotAvatar } from './avatar-art.jsx'
import { BotFormModal, CommandError, CreateDialog, GroupFormModal, SectionFormModal, useBotCommand } from './commands.jsx'
import { TeamSettingsDialog } from './TeamSettingsDialog.jsx'
import { activeSpeakersForRoom, approvalsForRoom, pausedWorksForRoom } from './store.js'

const EMPTY_SUB = () => () => {}
const EMPTY_PANEL = { activePanelId: null }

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

export function SessionRow({ sessionId, selected, openSession, label, icon: Icon, leading, badge, state, subtitle, urgent = false, timeLabel, t }) {
  const hasTwoLine = Boolean(subtitle || timeLabel)
  return <button /* exempt-ui01: sidebar tree row matches native workspace row geometry with dsw tokens */ type="button" className="omx-bot-session" title={label}
    aria-current={sessionId === selected ? 'page' : undefined} onClick={() => openSession(sessionId)}>
    {leading ?? (Icon ? <Icon size={14} aria-hidden="true" /> : null)}
    {hasTwoLine ? (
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

  const avatar = <BotAvatar bot={bot} size={18} />
  const mainBadge = isMain
    ? <Badge variant="brand" size="sm" className="omx-bot-main-badge">{t('mainBotBadge')}</Badge>
    : null
  const privateBadge = bot.private === true
    ? <Badge variant="warning" size="sm" className="omx-bot-private-badge">{t('privacyBadge')}</Badge>
    : null
  const rowBadges = (mainBadge || privateBadge) ? <>{mainBadge}{privateBadge}</> : null

  return <div>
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
    phase, bots = [], mainBotIds = [], sections = [], rooms = [], activeRoomId,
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
  const [groupsExpanded, setGroupsExpanded] = useState(true)
  const [form, setForm] = useState()
  const [deleteSectionTarget, setDeleteSectionTarget] = useState()
  const [collapsedMap, setCollapsedMap] = useState({})
  const contentId = useId()
  const groupsContentId = useId()
  const { busy: cmdBusy, error: cmdError, dismissError, submit } = useBotCommand(run)

  const visibleBots = useMemo(
    () => bots.filter(bot => bot.sessionId && !bot.hidden),
    [bots],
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
  const workspaceOptions = useMemo(
    () => workspaces.map(workspace => ({ value: workspace.workspaceId, label: workspace.title })),
    [workspaces],
  )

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
  const GroupsChevron = groupsExpanded ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular
  const ready = phase === 'ready'
  const firstWorkspaceId = workspaces[0]?.workspaceId
  const canCreateGroup = ready && !readOnly && eligibleGroupBots.length >= 2 && typeof resolvedCreateGroup === 'function'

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

  return <div className="omx-bots-tree-stack">
    <section className="omx-bots-tree" aria-label={t('bots')}>
    <div className="omx-bot-line">
      <button /* exempt-ui01: sidebar section header matches native workspace row geometry with dsw tokens */ type="button" className="omx-bot-group" title={t(expanded ? 'collapse' : 'expand', { name: t('bots') })} aria-expanded={expanded} aria-controls={contentId} onClick={() => setExpanded(!expanded)}>
        <Chevron size={12} aria-hidden="true" />
        <span className="omx-bot-row-name">{t('bots')}</span>
        {visibleBots.length > 0 && <Badge size="sm" variant="neutral">{visibleBots.length}</Badge>}
      </button>
      {ready && visibleBots.length > 0 && <IconButton variant="ghost" size="xs" title={t('createSection')} aria-label={t('createSection')}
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
      <IconButton variant="ghost" size="xs" title={t('createBot')} aria-label={t('createBot')} disabled={!ready || readOnly}
        onClick={() => { setExpanded(true); setForm({ kind: 'createBot' }) }}><IconPlusOutlineRegular size={14} /></IconButton>
    </div>

    <div id={contentId} hidden={!expanded}>
      {phase === 'loading' && <p className="omx-bot-caption" role="status">{t('loading')}</p>}
      {phase === 'error' && <div className="omx-bot-line"><p className="omx-bot-caption" role="status">{t('unavailable')}</p>
        <Button size="xs" variant="ghost" onClick={refresh}>{t('retry')}</Button></div>}

      {ready && visibleBots.length === 0 && <div className="omx-bot-onboard-card">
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
              <span className="omx-bot-section-count">{secBots.length}</span>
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
            {secBots.map(bot => <BotRow
              key={bot.id}
              bot={bot}
              isMain={mainBotIds.includes(bot.id)}
              readOnly={readOnly}
              selected={selected}
              t={t}
              statuses={statuses}
              approvals={approvals}
              pausedWorks={pausedWorks}
              activity={botActivity?.[bot.id]}
              openSession={openSession}
              createTask={onCreated => setForm({ kind: 'createTask', botId: bot.id, onCreated })}
            />)}
          </div>
        </div>
      })}

      {sortedSections.length > 0 && ungroupedBots.length > 0 && (
        <div className="omx-bot-ungrouped-label">{t('ungrouped')}</div>
      )}

      {ungroupedBots.map(bot => <BotRow
        key={bot.id}
        bot={bot}
        isMain={mainBotIds.includes(bot.id)}
        readOnly={readOnly}
        selected={selected}
        t={t}
        statuses={statuses}
        approvals={approvals}
        pausedWorks={pausedWorks}
        activity={botActivity?.[bot.id]}
        openSession={openSession}
        createTask={onCreated => setForm({ kind: 'createTask', botId: bot.id, onCreated })}
      />)}

      {(visibleBots.length > 0 || rooms.length > 0) && (
        <section className="omx-groups-tree omx-groups-nested" aria-label={t('groups')}>
          <div className="omx-bot-section-head">
            <button /* exempt-ui01: sidebar nested group header matches section toggle geometry with dsw tokens */ type="button" className="omx-bot-group omx-groups-subtoggle" title={t(groupsExpanded ? 'collapse' : 'expand', { name: t('groups') })} aria-expanded={groupsExpanded} aria-controls={groupsContentId} onClick={() => setGroupsExpanded(!groupsExpanded)}>
              <GroupsChevron size={11} aria-hidden="true" />
              <span className="omx-bot-row-name">{t('groups')}</span>
              {rooms.length > 0 && <span className="omx-bot-section-count">{rooms.length}</span>}
            </button>
            <IconButton
              variant="ghost"
              size="xs"
              title={eligibleGroupBots.length < 2 ? t('needTwoBotsForGroup') : t('createGroup')}
              aria-label={t('createGroup')}
              disabled={!canCreateGroup}
              onClick={() => { setGroupsExpanded(true); setForm({ kind: 'createGroup' }) }}
            >
              <IconPlusOutlineRegular size={13} />
            </IconButton>
          </div>

          <div id={groupsContentId} hidden={!groupsExpanded}>
            {ready && rooms.length === 0 && (
              <p className="omx-bot-caption omx-groups-empty">{eligibleGroupBots.length < 2 ? t('needTwoBotsForGroup') : t('noGroups')}</p>
            )}
            {(() => {
              const renderRoomButton = (room) => {
                const speakers = activeSpeakersForRoom(snapshot, room.id)
                const roomApprovals = approvalsForRoom(snapshot, room.id)
                const roomPaused = pausedWorksForRoom(snapshot, room.id)
                const roomState = (roomApprovals.length > 0 || roomPaused.length > 0)
                  ? 'waitingApproval'
                  : (speakers.length > 0 ? 'running' : 'idle')
                const isCurrentRoom = isRoomActive && (activeRoomId ? activeRoomId === room.id : rooms[0]?.id === room.id)
                return <div key={room.id} className="omx-bot-line">
                  <button /* exempt-ui01: sidebar tree row matches native workspace row geometry with dsw tokens */
                    type="button"
                    className="omx-bot-session"
                    title={room.name}
                    aria-current={isCurrentRoom ? 'page' : undefined}
                    onClick={() => openRoom?.(room.id)}
                  >
                    <IconUsersOutlineRegular size={14} aria-hidden="true" />
                    <span className="omx-bot-row-name">{room.name}</span>
                    <Badge size="sm" variant="neutral">{room.members?.length ?? 0}</Badge>
                    {roomState !== 'idle' && (
                      <span className="omx-bot-status-dot" data-state={roomState} role="img" aria-label={t(roomState)} title={t(roomState)} />
                    )}
                  </button>
                </div>
              }
              const sectioned = sortedSections
                .map(sec => ({ sec, list: rooms.filter(r => r.sectionId === sec.id) }))
                .filter(group => group.list.length > 0)
              const ungroupedRooms = rooms.filter(r => !r.sectionId || !sectionIds.has(r.sectionId))
              return <>
                {sectioned.map(({ sec, list }) => (
                  <div key={sec.id} className="omx-bot-section-block">
                    <div className="omx-bot-ungrouped-label">{sec.name}</div>
                    {list.map(renderRoomButton)}
                  </div>
                ))}
                {sectioned.length > 0 && ungroupedRooms.length > 0 && (
                  <div className="omx-bot-ungrouped-label">{t('ungrouped')}</div>
                )}
                {ungroupedRooms.map(renderRoomButton)}
              </>
            })()}
          </div>
        </section>
      )}
    </div>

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
