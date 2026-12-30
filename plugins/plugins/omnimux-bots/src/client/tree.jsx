import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Badge, Button, ConfirmModal, IconButton, IconCloseOutline16, IconEditOutline16, IconTrashOutline16, InputField, createPortalSafe } from 'dsh-ui-kit/controls'
import {
  IconAgentPresetOutlineRegular, IconChecklistOutlineRegular,
  IconChevronDownOutlineRegular, IconChevronRightOutlineRegular,
  IconInfoOutlineRegular, IconNewChatOutlineRegular, IconPlusOutlineRegular,
  IconProjectAddOutlineRegular, IconSearchOutlineRegular, IconSettingsOutlineRegular,
  IconUsersOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { BotAvatar } from './avatar-art.jsx'
import { BotHoverCard, HomeGlyph } from './BotHoverCard.jsx'
import { BotSidebarOptionsMenu, CollapseAllGlyph, ExpandAllGlyph, SlidersGlyph } from './BotSidebarOptionsMenu.jsx'
import {
  HOVER_CLOSE_DELAY_MS, HOVER_OPEN_DELAY_MS,
  formatShortRelativeTime, inHoverCardGraceArea, resolveBotSidebarSubtitle,
} from './bot-hover-card.js'
import { AttentionInbox } from './AttentionInbox.jsx'
import { BotTemplatesDialog } from './BotTemplatesDialog.jsx'
import { BotFormModal, CommandError, CreateDialog, DeleteBotConfirmModal, DeleteGroupConfirmModal, GroupFormModal, SectionFormModal, useBotCommand } from './commands.jsx'
import { SidebarContextMenu } from './SidebarContextMenu.jsx'
import { focusFirstFocusable, isImeComposing, stepMenuFocus, trapDialogFocus } from './a11y-helpers.js'
import { BOT_NAME_MAX, SECTION_NAME_MAX } from '../protocol.js'
import { TeamSettingsDialog } from './TeamSettingsDialog.jsx'
import {
  BOTS_HIDDEN_STORAGE_KEY,
  BOTS_VISIBILITY_EVENT,
  arrangeSidebarEntries,
  countActiveSidebarFilters,
  createBotsScrollWheelHandler,
  filterVisibleTasks,
  formatGroupSubtitle,
  orderUnifiedSidebarEntries,
  readBotsHidden,
  readManualEntryOrder,
  readSidebarView,
  reorderEntryKeys,
  sidebarEntryKey,
  writeBotsHidden,
  writeManualEntryOrder,
  writeSidebarView,
} from './sidebar-order.js'
import { matchesBotSearch } from './sidebar-search.js'
import {
  activeSpeakersForRoom, approvalsForRoom, attentionItems, formatWaitingDuration,
  partitionSidebarTasks, pausedWorksForRoom,
} from './store.js'

const EMPTY_SUB = () => () => {}
const EMPTY_PANEL = { activePanelId: null }

export const SIDEBAR_AVATAR_TILE_SIZE = 38
export const SIDEBAR_AVATAR_SIZE = 30
export const SIDEBAR_GROUP_MEMBER_AVATAR_SIZE = 18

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
  return formatShortRelativeTime(ts, t)
}

export function SessionRow({
  sessionId, selected, openSession, label, icon: Icon, leading, badge, state, subtitle, urgent = false, urgentCount = 0, timeLabel, rowKind, subKind, isMain = false, botId, roomId, pinned = false, onHoverEnter, onHoverLeave, onPointerDownRow, onKeyDown, t,
}) {
  const useRowBody = Boolean(subtitle || rowKind === 'bot' || rowKind === 'group')
  const isSelected = selected !== undefined && sessionId === selected
  const urgentLabel = urgentCount > 0 && typeof t === 'function' ? t('sidebarPendingCount', { count: urgentCount }) : undefined
  return <button /* exempt-ui01: sidebar tree row matches native workspace row geometry with dsw tokens */ type="button" className={subKind ? 'omx-bot-session omx-bot-sub-row' : 'omx-bot-session'} title={label}
    data-row-kind={rowKind || undefined}
    data-sub-kind={subKind || undefined}
    data-main={isMain ? 'true' : undefined}
    data-bot-id={botId || undefined}
    data-room-id={roomId || undefined}
    data-pinned={pinned ? 'true' : undefined}
    aria-current={isSelected ? 'page' : undefined}
    onPointerDown={onPointerDownRow}
    onKeyDown={onKeyDown}
    onClick={() => openSession(sessionId)}>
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
        {timeLabel && <span className="omx-bot-row-time">{timeLabel}</span>}
      </>
    )}
    {urgentCount > 0 && (
      <span className="omx-bot-urgent-badge" data-urgent-count={urgentCount} title={urgentLabel} aria-label={urgentLabel}>
        {urgentCount}
      </span>
    )}
    {!rowKind && state && state !== 'waiting' && state !== 'idle' && <span className="omx-bot-status-dot" data-state={state} role="img" aria-label={t(state)} title={t(state)} />}
  </button>
}

function BotAvatarSlot({ bot, state, t }) {
  const hasCornerStatus = Boolean(state && state !== 'idle' && state !== 'waiting')
  return (
    <span className="omx-bot-avatar-slot">
      <span className="omx-bot-avatar-tile" data-color={bot?.color || 'green'} data-has-status={hasCornerStatus ? 'true' : undefined}>
        <BotAvatar bot={bot} size={SIDEBAR_AVATAR_SIZE} />
      </span>
      {hasCornerStatus && (
        <span className="omx-bot-status-dot omx-bot-avatar-corner-dot" data-state={state} role="img" aria-label={t(state)} title={t(state)} />
      )}
    </span>
  )
}

function GroupAvatarCluster({ memberBots, state, t }) {
  const hasCornerStatus = Boolean(state && state !== 'idle' && state !== 'waiting')
  if (memberBots.length >= 2) {
    return (
      <span className="omx-group-avatar-cluster">
        <span className="omx-group-avatar-disc omx-group-avatar-back" data-color={memberBots[1]?.color || 'green'} aria-hidden="true">
          <BotAvatar bot={memberBots[1]} size={SIDEBAR_GROUP_MEMBER_AVATAR_SIZE} />
        </span>
        <span className="omx-group-avatar-disc omx-group-avatar-front" data-color={memberBots[0]?.color || 'green'} aria-hidden="true">
          <BotAvatar bot={memberBots[0]} size={SIDEBAR_GROUP_MEMBER_AVATAR_SIZE} />
        </span>
        {hasCornerStatus && (
          <span className="omx-bot-status-dot omx-bot-avatar-corner-dot" data-state={state} role="img" aria-label={t(state)} title={t(state)} />
        )}
      </span>
    )
  }
  if (memberBots.length === 1) {
    return <BotAvatarSlot bot={memberBots[0]} state={state} t={t} />
  }
  return (
    <span className="omx-bot-avatar-slot">
      <span className="omx-group-avatar-fallback" aria-hidden="true"><IconUsersOutlineRegular size={20} /></span>
      {hasCornerStatus && (
        <span className="omx-bot-status-dot omx-bot-avatar-corner-dot" data-state={state} role="img" aria-label={t(state)} title={t(state)} />
      )}
    </span>
  )
}

function GroupRow({
  room, roomRow, botsById, snapshot, isCurrentRoom, readOnly = false, canRename = true,
  isRenaming = false, renamingValue = '', renameInputRef,
  onRenameChange, onRenameCommit, onRenameCancel, onRequestRename,
  dropPosition, onEntryDragOver, onEntryDragLeave, onEntryDrop,
  openRoom, onContextMenu, onDragStartEntry, onDragEndEntry, onHoverEnter, onHoverLeave, onDismissHover, t,
}) {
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
  const lastTs = roomRow?.lastRow?.ts ?? roomRow?.lastRow?.at
  const timeLabel = formatCompactRelativeTime(lastTs, t)
  const memberBots = (room.members ?? []).map(id => botsById.get(id)).filter(Boolean)

  return <div
    className="omx-bot-row-wrap"
    data-row-kind="group"
    data-room-id={room.id}
    data-drop-position={dropPosition}
    onDragOver={onEntryDragOver}
    onDragLeave={onEntryDragLeave}
    onDrop={onEntryDrop}
  >
    <div
      className="omx-bot-line omx-group-line"
      data-row-kind="group"
      data-room-id={room.id}
      draggable={!readOnly && !isRenaming}
      onDragStart={readOnly || isRenaming ? undefined : event => { onDismissHover?.(); onDragStartEntry?.(event, { kind: 'group', id: room.id, sectionId: room.sectionId ?? '' }) }}
      onDragEnd={onDragEndEntry}
      onContextMenu={event => { onDismissHover?.(); onContextMenu?.(event, room) }}
      onPointerEnter={isRenaming ? undefined : event => onHoverEnter?.(event, { kind: 'group', id: room.id })}
      onPointerLeave={isRenaming ? undefined : event => onHoverLeave?.(event)}
    >
      {isRenaming ? (
        <div className="omx-bot-inline-rename-wrap" data-row-kind="group">
          <GroupAvatarCluster memberBots={memberBots} state={roomState} t={t} />
          <div className="omx-bot-row-body">
            <InputField
              ref={renameInputRef}
              className="omx-bot-inline-rename-input"
              aria-label={t('inlineRenameGroupLabel')}
              maxLength={60}
              value={renamingValue}
              onClick={event => event.stopPropagation()}
              onChange={event => onRenameChange?.(event.target.value)}
              onKeyDown={event => {
                if (isImeComposing(event)) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  event.stopPropagation()
                  onRenameCommit?.(true)
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  onRenameCancel?.()
                }
              }}
              onBlur={() => onRenameCommit?.(false)}
            />
          </div>
        </div>
      ) : (
        <SessionRow
          sessionId={room.id}
          selected={isCurrentRoom ? room.id : undefined}
          openSession={() => { onDismissHover?.(); openRoom?.(room.id) }}
          leading={<GroupAvatarCluster memberBots={memberBots} state={roomState} t={t} />}
          label={room.name}
          state={roomState === 'idle' ? undefined : roomState}
          subtitle={subtitle}
          urgent={urgent}
          urgentCount={urgentCount}
          timeLabel={timeLabel}
          rowKind="group"
          roomId={room.id}
          onPointerDownRow={onDismissHover}
          onKeyDown={event => {
            if (!readOnly && canRename && event.key === 'F2') {
              event.preventDefault()
              event.stopPropagation()
              onRequestRename?.(room)
            }
          }}
          t={t}
        />
      )}
    </div>
  </div>
}

function computeCreateMenuPosition(triggerEl) {
  const width = 176
  const rect = triggerEl?.getBoundingClientRect?.()
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    return { top: 64, left: 16 }
  }
  const top = Math.max(8, Math.min(rect.bottom + 4, vh - 180))
  const left = Math.max(8, Math.min(rect.right - width, vw - width - 8))
  return { top, left }
}

function computeWaitingPopoverPosition(triggerEl, popoverEl) {
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800
  const width = Math.min(316, Math.max(240, vw - 16))
  const rect = triggerEl?.getBoundingClientRect?.()
  const hasTrigger = rect && (rect.width > 0 || rect.height > 0)
  const popRect = popoverEl?.getBoundingClientRect?.()
  const measuredH = popRect?.height > 0 ? Math.min(popRect.height, vh - 16) : 220
  const left = vw <= 480
    ? 8
    : Math.max(8, Math.min(hasTrigger ? rect.left : 16, vw - width - 8))
  let top = hasTrigger ? rect.bottom + 6 : 56
  if (top + measuredH > vh - 8 && hasTrigger && rect.top - measuredH - 6 >= 8) {
    top = rect.top - measuredH - 6
  } else if (top + measuredH > vh - 8) {
    top = Math.max(8, vh - measuredH - 8)
  }
  return { top, left, width }
}

function BotRow({
  bot, isMain, readOnly = false, selected, t, createTask, openSession, onContextMenu,
  onDragStartEntry, onDragEndEntry, onHoverEnter, onHoverLeave, onDismissHover,
  statuses, approvals = [], pausedWorks = [], activity, waitingEntry, searchQuery = '',
  foldOverride, onSetFoldOverride, hideIdleTasks = false,
  isRenaming = false, renamingValue = '', renameInputRef,
  onRenameChange, onRenameCommit, onRenameCancel, onRequestRename,
  dropPosition, onEntryDragOver, onEntryDragLeave, onEntryDrop,
}) {
  const validTasks = (bot.tasks ?? []).filter(task => task.sessionId)
  const visiblePool = filterVisibleTasks(validTasks, {
    hideIdleTasks,
    selectedSessionId: selected,
    statuses,
    approvals,
    taskStatus,
  })
  const filteredTasks = searchQuery
    ? visiblePool.filter(task => matchesBotSearch(task.title, searchQuery))
    : visiblePool
  const ownsSelection = bot.sessionId === selected || validTasks.some(task => task.sessionId === selected
    || (task.segments ?? []).some(part => part.sessionId === selected))
  const prevOwnsSelectionRef = useRef(ownsSelection)
  const [historyExpanded, setHistoryExpanded] = useState(false)
  const [waitOpen, setWaitOpen] = useState(false)
  const [waitPos, setWaitPos] = useState({ top: 56, left: 16, width: 316 })
  const waitBtnRef = useRef(null)
  const waitPopRef = useRef(null)
  const waitCloseTimerRef = useRef(null)
  const waitOpenedByClickRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    const prev = prevOwnsSelectionRef.current
    prevOwnsSelectionRef.current = ownsSelection
    if (!prev && ownsSelection) {
      onSetFoldOverride?.(bot.id, undefined)
    }
  }, [ownsSelection, bot.id, onSetFoldOverride])

  const open = searchQuery && filteredTasks.length > 0 ? true : (foldOverride ?? ownsSelection)
  const showHomeSubRow = !searchQuery || matchesBotSearch(`${bot.name ?? ''} ${bot.role ?? ''}`, searchQuery)
  const childrenId = useId()
  const Chevron = open ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular
  const waits = Array.isArray(waitingEntry?.waits) ? waitingEntry.waits : []
  const hasWaits = waits.length > 0

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (waitCloseTimerRef.current) clearTimeout(waitCloseTimerRef.current)
    }
  }, [])

  useLayoutEffect(() => {
    if (!waitOpen || !hasWaits) return
    setWaitPos(computeWaitingPopoverPosition(waitBtnRef.current, waitPopRef.current))
  }, [waitOpen, hasWaits, waits.length])

  useEffect(() => {
    if (!hasWaits) {
      cancelWaitClose()
      if (waitOpen) setWaitOpen(false)
      return undefined
    }
    if (!waitOpen) return undefined
    if (waitOpenedByClickRef.current) {
      focusFirstFocusable(waitPopRef.current)
    }
    const updatePos = () => setWaitPos(computeWaitingPopoverPosition(waitBtnRef.current, waitPopRef.current))
    const onKeyDown = event => {
      const doc = waitPopRef.current?.ownerDocument ?? document
      const active = doc?.activeElement
      if (event.key === 'Tab') {
        if (waitOpenedByClickRef.current || waitPopRef.current?.contains(active)) {
          trapDialogFocus(waitPopRef.current, event)
        }
        return
      }
      if (event.key !== 'Escape' || isImeComposing(event)) return
      event.preventDefault()
      event.stopPropagation?.()
      const shouldRestore = waitOpenedByClickRef.current
        || Boolean(waitPopRef.current?.contains(active))
        || active === waitBtnRef.current
      waitOpenedByClickRef.current = false
      setWaitOpen(false)
      if (shouldRestore) waitBtnRef.current?.focus?.()
    }
    const onPointerDown = event => {
      const target = event?.target
      if (waitPopRef.current?.contains(target) || waitBtnRef.current?.contains(target)) return
      setWaitOpen(false)
    }
    window.addEventListener('resize', updatePos)
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('resize', updatePos)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [waitOpen, hasWaits])

  function cancelWaitClose() {
    if (waitCloseTimerRef.current) {
      clearTimeout(waitCloseTimerRef.current)
      waitCloseTimerRef.current = null
    }
  }

  function handleWaitHoverEnter() {
    cancelWaitClose()
    if (!waitOpen) waitOpenedByClickRef.current = false
    setWaitOpen(true)
  }

  function scheduleWaitClose() {
    if (waitOpenedByClickRef.current) return
    cancelWaitClose()
    waitCloseTimerRef.current = setTimeout(() => {
      waitCloseTimerRef.current = null
      const hoveredTrigger = waitBtnRef.current?.matches?.(':hover')
      const hoveredPop = waitPopRef.current?.matches?.(':hover')
      if (!hoveredTrigger && !hoveredPop && mountedRef.current) {
        setWaitOpen(false)
      }
    }, 160)
  }

  const { visible: renderedTasks, hiddenCount, totalOlderCount } = partitionSidebarTasks(
    searchQuery && !matchesBotSearch(`${bot.name ?? ''} ${bot.role ?? ''}`, searchQuery) ? filteredTasks : visiblePool,
    selected,
    { limit: 3, expanded: historyExpanded || Boolean(searchQuery) },
  )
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

  const { text: subtitle, urgent: subtitleUrgent } = resolveBotSidebarSubtitle({
    bot,
    activity,
    liveStatus,
    hasUrgent,
    displayUrgent,
    runningCount,
    t,
  })
  const timeLabel = formatCompactRelativeTime(activity?.lastActivityAt, t)

  const avatar = <BotAvatarSlot bot={bot} state={liveStatus} t={t} />
  const privateBadge = bot.private === true
    ? <Badge variant="warning" size="sm" className="omx-bot-private-badge">{t('privacyBadge')}</Badge>
    : null
  const rowBadges = privateBadge

  return <div
    className="omx-bot-row-wrap"
    data-row-kind="bot"
    data-bot-id={bot.id}
    data-main={isMain ? 'true' : undefined}
    data-pinned={bot.pinned ? 'true' : undefined}
    data-drop-position={dropPosition}
    onDragOver={onEntryDragOver}
    onDragLeave={onEntryDragLeave}
    onDrop={onEntryDrop}
  >
    <div
      className="omx-bot-line"
      data-pinned={bot.pinned ? 'true' : undefined}
      data-expanded={open ? 'true' : 'false'}
      data-has-waits={waits.length > 0 ? 'true' : undefined}
      draggable={!readOnly && !isRenaming}
      onDragStart={readOnly || isRenaming ? undefined : event => { onDismissHover?.(); onDragStartEntry?.(event, { kind: 'bot', id: bot.id, sectionId: bot.sectionId ?? '' }) }}
      onDragEnd={onDragEndEntry}
      onContextMenu={event => { onDismissHover?.(); onContextMenu?.(event, bot, { isMain, isRunning: liveStatus === 'running' }) }}
      onPointerEnter={isRenaming ? undefined : event => onHoverEnter?.(event, { kind: 'bot', id: bot.id })}
      onPointerLeave={isRenaming ? undefined : event => onHoverLeave?.(event)}
    >
      {isRenaming ? (
        <div className="omx-bot-inline-rename-wrap" data-row-kind="bot">
          {avatar}
          <div className="omx-bot-row-body">
            <InputField
              ref={renameInputRef}
              className="omx-bot-inline-rename-input"
              aria-label={t('inlineRenameBotLabel')}
              maxLength={BOT_NAME_MAX}
              value={renamingValue}
              onClick={event => event.stopPropagation()}
              onChange={event => onRenameChange?.(event.target.value)}
              onKeyDown={event => {
                if (isImeComposing(event)) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  event.stopPropagation()
                  onRenameCommit?.(true)
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  onRenameCancel?.()
                }
              }}
              onBlur={() => onRenameCommit?.(false)}
            />
          </div>
        </div>
      ) : (
        <>
          <SessionRow
            sessionId={bot.sessionId}
            selected={open ? undefined : selected}
            openSession={id => { onDismissHover?.(); openSession(id) }}
            leading={avatar}
            label={bot.name}
            badge={rowBadges}
            state={liveStatus}
            subtitle={subtitle}
            urgent={subtitleUrgent}
            urgentCount={displayUrgent}
            timeLabel={timeLabel}
            rowKind="bot"
            isMain={isMain}
            botId={bot.id}
            pinned={bot.pinned === true}
            onPointerDownRow={onDismissHover}
            onKeyDown={event => {
              if (!readOnly && event.key === 'F2') {
                event.preventDefault()
                event.stopPropagation()
                onRequestRename?.(bot)
              }
            }}
            t={t}
          />
          <span className="omx-bot-row-end-controls">
            <IconButton size="xs" variant="ghost" className="omx-bot-hover-action omx-bot-add-task-btn" title={t('createTask')} aria-label={t('createTask')}
              disabled={readOnly}
              onClick={event => {
                event.stopPropagation()
                onDismissHover?.()
                createTask(() => onSetFoldOverride?.(bot.id, true))
              }}><IconPlusOutlineRegular size={13} /></IconButton>
            <IconButton size="xs" variant="ghost" className="omx-bot-fold-btn" title={t(open ? 'collapse' : 'expand', { name: bot.name })}
              aria-label={t(open ? 'collapse' : 'expand', { name: bot.name })}
              aria-expanded={open} aria-controls={childrenId}
              onClick={event => {
                event.stopPropagation()
                onDismissHover?.()
                onSetFoldOverride?.(bot.id, !open)
              }}><Chevron size={13} /></IconButton>
          </span>
        </>
      )}
      {!isRenaming && waits.length > 0 && <Button
        ref={waitBtnRef}
        size="xs"
        variant="secondary"
        className="omx-waiting-trigger"
        data-omx-waiting-trigger={bot.id}
        aria-haspopup="dialog"
        aria-expanded={waitOpen}
        onClick={event => {
          event.stopPropagation()
          onDismissHover?.()
          cancelWaitClose()
          if (waitOpen && !waitOpenedByClickRef.current) {
            waitOpenedByClickRef.current = true
            focusFirstFocusable(waitPopRef.current)
            return
          }
          if (!waitOpen) {
            waitOpenedByClickRef.current = true
            setWaitPos(computeWaitingPopoverPosition(waitBtnRef.current, waitPopRef.current))
          } else {
            waitOpenedByClickRef.current = false
          }
          setWaitOpen(prev => !prev)
        }}
        onPointerEnter={handleWaitHoverEnter}
        onPointerLeave={scheduleWaitClose}
        onMouseEnter={handleWaitHoverEnter}
        onMouseLeave={scheduleWaitClose}
      >
        {t('waiting')}
      </Button>}
    </div>
    {waitOpen && waits.length > 0 && createPortalSafe(
      <div
        ref={waitPopRef}
        className="omx-waiting-popover"
        role="dialog"
        aria-label={t('waitingDetailTitle')}
        style={{
          '--omnimux-bots-popover-top': `${waitPos.top}px`,
          '--omnimux-bots-popover-left': `${waitPos.left}px`,
          '--omnimux-bots-popover-width': `${waitPos.width}px`,
        }}
        onPointerEnter={cancelWaitClose}
        onPointerLeave={scheduleWaitClose}
        onMouseEnter={cancelWaitClose}
        onMouseLeave={scheduleWaitClose}
      >
        <div className="omx-task-popover-head">
          <span className="omx-task-popover-title">{t('waitingDetailTitle')}</span>
          <IconButton
            size="sm"
            variant="ghost"
            aria-label={t('close')}
            onClick={() => {
              waitOpenedByClickRef.current = false
              setWaitOpen(false)
              waitBtnRef.current?.focus?.()
            }}
          >
            <IconCloseOutline16 size={14} />
          </IconButton>
        </div>
        <div className="omx-waiting-detail-list">
          {waits.map(wait => {
            const target = wait.name ?? wait.to ?? wait.room ?? wait.id
            const dur = formatWaitingDuration(wait.since, t)
            const summary = wait.kind === 'approval'
              ? t('waitingApprovalItem', { reason: wait.title || target })
              : t('waitingWorkItem', { target })
            return (
              <div key={wait.id} className="omx-waiting-detail-row">
                <div className="omx-task-meta">
                  <span className="omx-task-name">{summary}</span>
                  {wait.ref && <Badge size="sm" variant="neutral">{`#${wait.ref}`}</Badge>}
                  {dur && <span className="omx-bot-caption">{dur}</span>}
                </div>
                {wait.sessionId && openSession && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setWaitOpen(false)
                      openSession(wait.sessionId)
                    }}
                  >
                    {t('openTaskSession')}
                  </Button>
                )}
              </div>
            )
          })}
        </div>
      </div>,
      document.body,
    )}
    <div id={childrenId} hidden={!open}>
      <div className="omx-bot-children">
        {showHomeSubRow && (
          <SessionRow
            sessionId={bot.sessionId}
            selected={selected}
            openSession={openSession}
            leading={<HomeGlyph size={15} />}
            label={t('sidebarMainChat')}
            timeLabel={timeLabel}
            subKind="home"
            t={t}
          />
        )}
        {renderedTasks.map(task => {
          const hasApproval = approvals.some(a => a.taskId === task.id || a.sessionId === task.sessionId)
          const rawState = taskStatus(task, statuses?.get?.(task.sessionId))
          const state = hasApproval && rawState !== 'done' && rawState !== 'failed' && rawState !== 'stopped'
            ? 'waitingApproval'
            : rawState
          return <SessionRow key={task.id} sessionId={task.sessionId} selected={selected}
            openSession={openSession} icon={IconChecklistOutlineRegular} label={task.title} state={state} t={t} />
        })}
        {!searchQuery && (hiddenCount > 0 || (historyExpanded && totalOlderCount > 0)) && (
          <Button
            size="xs"
            variant="ghost"
            className="omx-bot-history-toggle"
            aria-expanded={historyExpanded}
            onClick={() => setHistoryExpanded(prev => !prev)}
          >
            {t(historyExpanded ? 'sidebarHistoryCollapse' : 'sidebarHistoryToggle', { count: historyExpanded ? totalOlderCount : hiddenCount })}
          </Button>
        )}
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
  updateGroup,
  readCatalogs,
}) {
  const botsClient = botsClientProp ?? hooks?.bots
  const resolvedCreateGroup = createGroup ?? botsClient?.createGroup
  const resolvedUpdateGroup = updateGroup ?? botsClient?.updateGroup
  const snapshot = useBots(state => state)
  const {
    phase, bots = [], mainBotIds = [], sections = [], rooms = [], roomRows = [], activeRoomId,
    privateArchives = [], envProfiles = [], localAgents, readOnly = false, approvals = [], pausedWorks = [], waiting = {},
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
  const [deleteBotTarget, setDeleteBotTarget] = useState()
  const [deleteGroupTarget, setDeleteGroupTarget] = useState()
  const [contextMenu, setContextMenu] = useState(null)
  const [renamingTarget, setRenamingTarget] = useState(null)
  const [renamingValue, setRenamingValue] = useState('')
  const [dragPayload, setDragPayload] = useState(null)
  const [dropTarget, setDropTarget] = useState(null)
  const [toastState, setToastState] = useState(null)
  const [collapsedMap, setCollapsedMap] = useState({})
  const [botFoldMap, setBotFoldMap] = useState({})
  const [botsHidden, setBotsHidden] = useState(() => readBotsHidden())
  const [sidebarView, setSidebarView] = useState(() => readSidebarView())
  const [manualOrder, setManualOrder] = useState(() => readManualEntryOrder())
  const [optionsMenuOpen, setOptionsMenuOpen] = useState(false)
  const [createMenuOpen, setCreateMenuOpen] = useState(false)
  const [createMenuPos, setCreateMenuPos] = useState({ top: 64, left: 16 })
  const [attentionOpen, setAttentionOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [hoverCard, setHoverCard] = useState(null)
  const normalizedQuery = searchQuery.trim().toLowerCase()
  const createBtnRef = useRef(null)
  const createMenuRef = useRef(null)
  const optionsBtnRef = useRef(null)
  const attentionBtnRef = useRef(null)
  const searchBtnRef = useRef(null)
  const searchInputRef = useRef(null)
  const hoverCardRef = useRef(null)
  const hoverOpenTimerRef = useRef(null)
  const hoverCloseTimerRef = useRef(null)
  const hoverCrossingCleanupRef = useRef(null)
  const hoverCardActiveRef = useRef(null)
  const botsScrollRef = useRef(null)
  const renameInputRef = useRef(null)
  const pendingFocusTargetRef = useRef(null)
  const renameEscapeRef = useRef(false)
  const renameSubmittingRef = useRef(false)
  const copyTimerRef = useRef(null)
  const mountedRef = useRef(true)
  const readOnlyRef = useRef(readOnly)
  readOnlyRef.current = readOnly
  const contentId = useId()
  const { busy: cmdBusy, error: cmdError, errorDetails: cmdErrorDetails, dismissError, submit } = useBotCommand(run)
  const [inlineError, setInlineError] = useState('')

  const setBotFoldOverride = useMemo(() => (botId, nextVal) => {
    setBotFoldMap(prev => {
      if (prev[botId] === nextVal) return prev
      if (nextVal === undefined) {
        const copy = { ...prev }
        delete copy[botId]
        return copy
      }
      return { ...prev, [botId]: nextVal }
    })
  }, [])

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
  const matchingBots = useMemo(() => {
    if (!normalizedQuery) return visibleBots
    return visibleBots.filter(bot => (
      matchesBotSearch(`${bot.name ?? ''} ${bot.role ?? ''}`, normalizedQuery)
      || (bot.tasks ?? []).some(task => task?.sessionId && matchesBotSearch(task.title, normalizedQuery))
    ))
  }, [visibleBots, normalizedQuery])
  const matchingRooms = useMemo(() => {
    if (!normalizedQuery) return rooms
    return rooms.filter(room => matchesBotSearch(room.name, normalizedQuery))
  }, [rooms, normalizedQuery])
  const ungroupedBots = useMemo(
    () => matchingBots.filter(bot => !bot.sectionId || !sectionIds.has(bot.sectionId)),
    [matchingBots, sectionIds],
  )
  const ungroupedRooms = useMemo(
    () => matchingRooms.filter(room => !room.sectionId || !sectionIds.has(room.sectionId)),
    [matchingRooms, sectionIds],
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

  hoverCardActiveRef.current = hoverCard

  function clearHoverTimers() {
    if (hoverOpenTimerRef.current) {
      clearTimeout(hoverOpenTimerRef.current)
      hoverOpenTimerRef.current = null
    }
    if (hoverCloseTimerRef.current) {
      clearTimeout(hoverCloseTimerRef.current)
      hoverCloseTimerRef.current = null
    }
    if (hoverCrossingCleanupRef.current) {
      hoverCrossingCleanupRef.current()
      hoverCrossingCleanupRef.current = null
    }
  }

  function dismissHoverCard() {
    clearHoverTimers()
    setHoverCard(null)
  }

  function handleRowHoverEnter(event, target) {
    if (event?.pointerType === 'touch') return
    if (createMenuOpen || optionsMenuOpen || attentionOpen || contextMenu || renamingTarget) return
    clearHoverTimers()
    const anchorEl = event?.currentTarget?.closest?.('.omx-bot-line') ?? event?.currentTarget
    if (!anchorEl) return
    if (hoverCardActiveRef.current) {
      setHoverCard({ kind: target.kind, id: target.id, anchorEl })
      return
    }
    hoverOpenTimerRef.current = setTimeout(() => {
      hoverOpenTimerRef.current = null
      if (!mountedRef.current) return
      setHoverCard({ kind: target.kind, id: target.id, anchorEl })
    }, HOVER_OPEN_DELAY_MS)
  }

  function scheduleHoverClose() {
    if (hoverCloseTimerRef.current) clearTimeout(hoverCloseTimerRef.current)
    hoverCloseTimerRef.current = setTimeout(() => {
      hoverCloseTimerRef.current = null
      if (!mountedRef.current) return
      if (hoverCrossingCleanupRef.current) {
        hoverCrossingCleanupRef.current()
        hoverCrossingCleanupRef.current = null
      }
      setHoverCard(null)
    }, HOVER_CLOSE_DELAY_MS)
  }

  function handleRowHoverLeave(event) {
    if (hoverOpenTimerRef.current) {
      clearTimeout(hoverOpenTimerRef.current)
      hoverOpenTimerRef.current = null
    }
    const active = hoverCardActiveRef.current
    if (!active) return
    if (event?.relatedTarget && active.anchorEl?.contains?.(event.relatedTarget)) {
      return
    }
    if (event?.pointerType === 'touch') {
      dismissHoverCard()
      return
    }
    const cardRect = hoverCardRef.current?.getBoundingClientRect?.()
    const anchorRect = active.anchorEl?.getBoundingClientRect?.()
    if (!cardRect || !anchorRect || (cardRect.width === 0 && cardRect.height === 0)) {
      scheduleHoverClose()
      return
    }
    const clamp = (val, min, max) => Math.max(min, Math.min(max, val))
    const exitX = cardRect.left >= anchorRect.right - 2
      ? anchorRect.right
      : cardRect.right <= anchorRect.left + 2
        ? anchorRect.left
        : clamp(Number.isFinite(event?.clientX) ? event.clientX : (anchorRect.left + anchorRect.right) / 2, anchorRect.left, anchorRect.right)
    const exitY = cardRect.top >= anchorRect.bottom - 2
      ? anchorRect.bottom
      : cardRect.bottom <= anchorRect.top + 2
        ? anchorRect.top
        : clamp(Number.isFinite(event?.clientY) ? event.clientY : (anchorRect.top + anchorRect.bottom) / 2, anchorRect.top, anchorRect.bottom)
    const exit = { x: exitX, y: exitY }
    if (hoverCrossingCleanupRef.current) {
      hoverCrossingCleanupRef.current()
      hoverCrossingCleanupRef.current = null
    }
    const onMove = moveEvent => {
      const target = moveEvent?.target
      if (hoverCardRef.current?.contains?.(target)) {
        clearHoverTimers()
        return
      }
      const insideCorridor = inHoverCardGraceArea(
        { x: moveEvent.clientX, y: moveEvent.clientY },
        exit,
        cardRect,
      )
      if (!insideCorridor) {
        dismissHoverCard()
      }
    }
    document.addEventListener('pointermove', onMove, { capture: true, passive: true })
    hoverCrossingCleanupRef.current = () => {
      document.removeEventListener('pointermove', onMove, true)
    }
    scheduleHoverClose()
  }

  function handleCardHoverEnter() {
    clearHoverTimers()
  }

  function handleCardHoverLeave() {
    scheduleHoverClose()
  }

  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) return undefined
    const onVisibility = event => {
      const detail = event?.detail
      const nextHidden = typeof detail?.hidden === 'boolean' ? detail.hidden : readBotsHidden(window)
      setBotsHidden(nextHidden)
      if (!nextHidden) setToastState(prev => (prev?.kind === 'botsHidden' ? null : prev))
    }
    const onStorage = event => {
      if (event?.key === null || event?.key === BOTS_HIDDEN_STORAGE_KEY) {
        const nextHidden = readBotsHidden(window)
        setBotsHidden(nextHidden)
        if (!nextHidden) setToastState(prev => (prev?.kind === 'botsHidden' ? null : prev))
      }
    }
    window.addEventListener(BOTS_VISIBILITY_EVENT, onVisibility)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(BOTS_VISIBILITY_EVENT, onVisibility)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  useEffect(() => {
    if (!wide || readOnly || phase !== 'ready') {
      setContextMenu(null)
      setRenamingTarget(null)
      setRenamingValue('')
      setDragPayload(null)
      setDropTarget(null)
    }
    if (!wide || phase !== 'ready') {
      setCreateMenuOpen(false)
      setOptionsMenuOpen(false)
      setAttentionOpen(false)
      setSearchOpen(false)
      setSearchQuery('')
      dismissHoverCard()
    }
  }, [wide, readOnly, phase])

  useEffect(() => {
    if (createMenuOpen || optionsMenuOpen || attentionOpen || contextMenu || renamingTarget) {
      dismissHoverCard()
    }
  }, [createMenuOpen, optionsMenuOpen, attentionOpen, contextMenu, renamingTarget])

  useEffect(() => {
    if (!searchOpen) return undefined
    const focusInput = () => {
      const input = searchInputRef.current
      if (input?.focus) input.focus()
    }
    if (typeof requestAnimationFrame !== 'function') {
      focusInput()
      return undefined
    }
    const raf = requestAnimationFrame(focusInput)
    return () => cancelAnimationFrame(raf)
  }, [searchOpen])

  useEffect(() => {
    if (!hoverCard) return undefined
    const onKeyDown = event => {
      if (event.key === 'Escape' && !isImeComposing(event)) {
        dismissHoverCard()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [hoverCard])

  const hoveredBot = hoverCard?.kind === 'bot' ? botsById.get(hoverCard.id) : undefined
  const hoveredRoom = hoverCard?.kind === 'group' ? rooms.find(r => r.id === hoverCard.id) : undefined
  const hoveredBotMeta = useMemo(() => {
    if (!hoveredBot) return null
    const approvalHits = approvals.filter(a => a.botId === hoveredBot.id).length
      + pausedWorks.filter(p => p.from === hoveredBot.id || p.to === hoveredBot.id).length
    const nativeSt = botStatus(statuses?.get?.(hoveredBot.sessionId))
    const act = botActivity?.[hoveredBot.id]
    const urgentCount = Math.max(act?.pendingApprovalCount ?? 0, approvalHits)
    const hasUrgent = nativeSt === 'waitingApproval' || urgentCount > 0
    const runningCount = Math.max(
      act?.runningTaskCount ?? 0,
      (hoveredBot.tasks ?? []).filter(tk => tk.status === 'running').length + (nativeSt === 'running' ? 1 : 0),
    )
    const liveStatus = hasUrgent
      ? 'waitingApproval'
      : ((nativeSt === 'running' || runningCount > 0) ? 'running' : nativeSt)
    return {
      isMain: mainBotIds.includes(hoveredBot.id),
      liveStatus,
      statusLabel: t(liveStatus === 'idle' ? 'idle' : liveStatus),
      activity: act,
    }
  }, [hoveredBot, approvals, pausedWorks, statuses, botActivity, mainBotIds, t])
  const hoveredRoomMeta = useMemo(() => {
    if (!hoveredRoom) return null
    const speakers = activeSpeakersForRoom(snapshot, hoveredRoom.id)
    const urgentCount = approvalsForRoom(snapshot, hoveredRoom.id).length + pausedWorksForRoom(snapshot, hoveredRoom.id).length
    const memberBots = (hoveredRoom.members ?? []).map(id => botsById.get(id)).filter(Boolean)
    const statusLabel = urgentCount > 0
      ? t('sidebarPendingCount', { count: urgentCount })
      : (speakers.length > 0 ? t('running') : t('idle'))
    return {
      roomRow: roomRowById.get(hoveredRoom.id),
      memberBots,
      speakers,
      urgentCount,
      statusLabel,
    }
  }, [hoveredRoom, snapshot, botsById, roomRowById, t])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      clearHoverTimers()
    }
  }, [])

  useEffect(() => {
    if (renamingTarget) {
      renameEscapeRef.current = false
      renameSubmittingRef.current = false
      const input = renameInputRef.current
      input?.focus?.()
      input?.select?.()
      return
    }
    const target = pendingFocusTargetRef.current
    if (!target) return
    pendingFocusTargetRef.current = null
    if (target.kind === 'section') {
      const blocks = Array.from(botsScrollRef.current?.querySelectorAll?.('.omx-bot-section-block') ?? [])
      const block = blocks.find(el => el.getAttribute?.('data-section-id') === target.id)
      block?.querySelector?.('.omx-bot-section-toggle')?.focus?.()
    } else if (target.kind === 'bot') {
      const rows = Array.from(botsScrollRef.current?.querySelectorAll?.('button.omx-bot-session[data-row-kind="bot"]') ?? [])
      rows.find(el => el.getAttribute?.('data-bot-id') === target.id)?.focus?.()
    } else if (target.kind === 'group') {
      const rows = Array.from(botsScrollRef.current?.querySelectorAll?.('button.omx-bot-session[data-row-kind="group"]') ?? [])
      rows.find(el => el.getAttribute?.('data-room-id') === target.id)?.focus?.()
    }
  }, [renamingTarget])

  useEffect(() => {
    if (!createMenuOpen) return undefined
    focusFirstFocusable(createMenuRef.current)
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
    const handleScroll = () => dismissHoverCard()
    // Bind natively so stopPropagation runs before DSH scrollArea's bubble-phase wheel handoff listener.
    scroller.addEventListener('wheel', handleNativeWheel, { passive: true })
    scroller.addEventListener('scroll', handleScroll, { passive: true })
    window.addEventListener('scroll', handleScroll, { capture: true, passive: true })
    return () => {
      scroller.removeEventListener('wheel', handleNativeWheel)
      scroller.removeEventListener('scroll', handleScroll)
      window.removeEventListener('scroll', handleScroll, true)
    }
  }, [wide, botsHidden])

  if (!wide) {
    const railUrgent = approvals.length + pausedWorks.length
    return <div className="omx-bot-rail">
      <IconButton size="sm" variant="ghost" aria-label={t('bots')} title={t('bots')} onClick={() => {
        if (botsHidden) {
          setBotsHidden(false)
          writeBotsHidden(typeof window !== 'undefined' ? window : undefined, false)
        }
        setExpanded(true)
        expandSidebar()
      }}>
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

  const ready = phase === 'ready'
  const firstWorkspaceId = workspaces[0]?.workspaceId
  const canCreateGroup = ready && !readOnly && eligibleGroupBots.length >= 2 && typeof resolvedCreateGroup === 'function'
  const canRenameGroup = ready && !readOnly && typeof resolvedUpdateGroup === 'function'
  const totalEntries = visibleBots.length + rooms.length
  const activeFilterCount = countActiveSidebarFilters(sidebarView)
  const createMenuStyle = {
    '--omnimux-bots-popover-top': `${createMenuPos.top}px`,
    '--omnimux-bots-popover-left': `${createMenuPos.left}px`,
  }

  function getEntryMeta(entry) {
    if (entry.kind === 'group') {
      const rr = roomRowById.get(entry.room.id)
      const urgentCount = approvalsForRoom(snapshot, entry.room.id).length
        + pausedWorksForRoom(snapshot, entry.room.id).length
      const speakers = activeSpeakersForRoom(snapshot, entry.room.id)
      const liveStatus = urgentCount > 0
        ? 'waitingApproval'
        : (speakers.length > 0 ? 'running' : 'idle')
      const lastActivityAt = Number(rr?.lastRow?.ts ?? rr?.lastRow?.at ?? entry.room.createdAt) || 0
      return { liveStatus, isSelected: false, lastActivityAt }
    }
    const bot = entry.bot
    const act = botActivity?.[bot.id]
    const approvalHits = approvals.filter(a => a.botId === bot.id).length
      + pausedWorks.filter(p => p.from === bot.id || p.to === bot.id).length
    const nativeSt = botStatus(statuses?.get?.(bot.sessionId))
    const urgentCount = Math.max(act?.pendingApprovalCount ?? 0, approvalHits)
    const hasUrgent = nativeSt === 'waitingApproval' || urgentCount > 0
    const runningCount = Math.max(
      act?.runningTaskCount ?? 0,
      (bot.tasks ?? []).filter(tk => tk.status === 'running').length + (nativeSt === 'running' ? 1 : 0),
    )
    const liveStatus = hasUrgent
      ? 'waitingApproval'
      : ((nativeSt === 'running' || runningCount > 0) ? 'running' : nativeSt)
    const isSelected = bot.sessionId === selected || (bot.tasks ?? []).some(task => task.sessionId === selected
      || (task.segments ?? []).some(part => part.sessionId === selected))
    const lastActivityAt = Number(act?.lastActivityAt ?? 0) || 0
    return { liveStatus, isSelected, lastActivityAt }
  }

  const arrangedSections = sortedSections.map(sec => {
    const secBots = matchingBots.filter(bot => bot.sectionId === sec.id)
    const secRooms = matchingRooms.filter(room => room.sectionId === sec.id)
    const baseEntries = orderUnifiedSidebarEntries({ bots: secBots, rooms: secRooms, mainBotIds })
    const { visible, hiddenByFilterCount } = arrangeSidebarEntries({
      entries: baseEntries,
      view: sidebarView,
      manualOrder,
      getEntryMeta,
    })
    return { sec, secBots, secRooms, entries: visible, hiddenByFilterCount }
  })

  const arrangedUngrouped = arrangeSidebarEntries({
    entries: ungroupedEntries,
    view: sidebarView,
    manualOrder,
    getEntryMeta,
  })

  const allVisibleEntries = [
    ...arrangedSections.flatMap(item => item.entries),
    ...arrangedUngrouped.visible,
  ]
  const totalHiddenByFilter = arrangedSections.reduce((sum, item) => sum + item.hiddenByFilterCount, 0)
    + arrangedUngrouped.hiddenByFilterCount
  const visibleTotal = allVisibleEntries.length
  const visibleFoldableBots = allVisibleEntries.filter(e => e.kind === 'bot').map(e => e.bot)
  const isBotCurrentlyOpen = bot => {
    const validTasks = (bot.tasks ?? []).filter(task => task.sessionId)
    const ownsSel = bot.sessionId === selected || validTasks.some(task => task.sessionId === selected
      || (task.segments ?? []).some(part => part.sessionId === selected))
    return (botFoldMap[bot.id] ?? ownsSel) === true
  }
  const allBotsCollapsed = visibleFoldableBots.length > 0 && visibleFoldableBots.every(bot => !isBotCurrentlyOpen(bot))

  function handleUpdateView(patch) {
    setSidebarView(prev => {
      const next = { ...prev, ...patch }
      writeSidebarView(typeof window !== 'undefined' ? window : undefined, next)
      return next
    })
  }

  function handleClearFilters() {
    handleUpdateView({ hideIdleBots: false, hideIdleTasks: false })
  }

  function handleToggleCollapseAll() {
    const nextOpen = allBotsCollapsed
    setBotFoldMap(prev => {
      const next = { ...prev }
      for (const bot of visibleFoldableBots) {
        next[bot.id] = nextOpen
      }
      return next
    })
  }

  function showToast(message, actionLabel, onAction, kind) {
    setToastState({ message, actionLabel, onAction, kind })
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null
      setToastState(null)
    }, actionLabel ? 4500 : 1800)
  }

  function handleHideBots() {
    dismissHoverCard()
    setCreateMenuOpen(false)
    setOptionsMenuOpen(false)
    setAttentionOpen(false)
    setContextMenu(null)
    setBotsHidden(true)
    writeBotsHidden(typeof window !== 'undefined' ? window : undefined, true)
    showToast(t('botsHiddenToast'), t('reopenAction'), () => {
      setBotsHidden(false)
      writeBotsHidden(typeof window !== 'undefined' ? window : undefined, false)
    }, 'botsHidden')
  }

  function handleRestoreBots() {
    setToastState(prev => (prev?.kind === 'botsHidden' ? null : prev))
    setBotsHidden(false)
    writeBotsHidden(typeof window !== 'undefined' ? window : undefined, false)
  }

  function handleToggleCreateMenu() {
    setOptionsMenuOpen(false)
    setAttentionOpen(false)
    if (!createMenuOpen) {
      setCreateMenuPos(computeCreateMenuPosition(createBtnRef.current))
    }
    setCreateMenuOpen(prev => !prev)
  }

  function handleCreateMenuKeyDown(event) {
    stepMenuFocus(createMenuRef.current, event, '[role="menuitem"]:not(:disabled)')
  }

  function showCopyToast(label) {
    showToast(label)
  }

  function handleCopyId(idValue) {
    if (!idValue) return
    const writePromise = navigator?.clipboard?.writeText?.(idValue)
    if (writePromise && typeof writePromise.then === 'function') {
      void writePromise.then(() => {
        if (mountedRef.current) showCopyToast(t('copiedId'))
      }).catch(err => {
        console.debug?.('omnimux-bots: clipboard copy failed', err?.message)
      })
      return
    }
    showCopyToast(t('copiedId'))
  }

  function contextMenuPoint(event, triggerEl) {
    const x = Number(event?.clientX)
    const y = Number(event?.clientY)
    if (Number.isFinite(x) && Number.isFinite(y) && (x !== 0 || y !== 0)) {
      return { x, y }
    }
    const rect = triggerEl?.getBoundingClientRect?.()
    if (rect && (rect.width > 0 || rect.height > 0)) {
      return { x: rect.left + 12, y: rect.bottom + 4 }
    }
    return { x: 24, y: 64 }
  }

  function openBotsSectionContextMenu(event) {
    if (!ready) return
    event.preventDefault()
    event.stopPropagation()
    setCreateMenuOpen(false)
    setOptionsMenuOpen(false)
    setAttentionOpen(false)
    const { x, y } = contextMenuPoint(event, event.currentTarget)
    setContextMenu({
      kind: 'botsSection',
      id: 'bots',
      x,
      y,
      triggerEl: event.currentTarget,
    })
  }

  function openBotContextMenu(event, bot, meta = {}) {
    if (!ready) return
    event.preventDefault()
    event.stopPropagation()
    setCreateMenuOpen(false)
    setOptionsMenuOpen(false)
    setAttentionOpen(false)
    const triggerEl = event.currentTarget?.querySelector?.('button.omx-bot-session') ?? event.currentTarget
    const { x, y } = contextMenuPoint(event, triggerEl)
    setContextMenu({
      kind: 'bot',
      id: bot.id,
      x,
      y,
      triggerEl,
      bot,
      isMain: Boolean(meta.isMain),
      isRunning: Boolean(meta.isRunning),
    })
  }

  function openGroupContextMenu(event, room) {
    if (!ready) return
    event.preventDefault()
    event.stopPropagation()
    setCreateMenuOpen(false)
    setOptionsMenuOpen(false)
    setAttentionOpen(false)
    const triggerEl = event.currentTarget?.querySelector?.('button.omx-bot-session') ?? event.currentTarget
    const { x, y } = contextMenuPoint(event, triggerEl)
    setContextMenu({
      kind: 'group',
      id: room.id,
      x,
      y,
      triggerEl,
      room,
    })
  }

  function openSectionContextMenu(event, section, sectionIndex) {
    if (!ready) return
    event.preventDefault()
    event.stopPropagation()
    setCreateMenuOpen(false)
    setOptionsMenuOpen(false)
    setAttentionOpen(false)
    const triggerEl = event.currentTarget?.querySelector?.('button.omx-bot-section-toggle') ?? event.currentTarget
    const { x, y } = contextMenuPoint(event, triggerEl)
    setContextMenu({
      kind: 'section',
      id: section.id,
      x,
      y,
      triggerEl,
      section,
      sectionIndex,
    })
  }

  function moveBotToSection(bot, targetSectionId, onDone) {
    if (!bot || readOnly) return null
    const nextSectionId = targetSectionId || null
    if ((bot.sectionId ?? null) === nextSectionId) return null
    return submit({ action: 'setFlags', botId: bot.id, sectionId: nextSectionId }, onDone)
  }

  function moveGroupToSection(room, targetSectionId, onDone) {
    if (!room || readOnly) return null
    const nextSectionId = targetSectionId || null
    if ((room.sectionId ?? null) === nextSectionId) return null
    if (nextSectionId) {
      return submit({ action: 'saveSection', id: nextSectionId, add: [room.id] }, onDone)
    }
    if (room.sectionId) {
      return submit({ action: 'saveSection', id: room.sectionId, remove: [room.id] }, onDone)
    }
    return null
  }

  function startInlineRename(kind, item) {
    if (!item || readOnly) return
    if (kind === 'group' && !canRenameGroup) return
    dismissHoverCard()
    pendingFocusTargetRef.current = null
    renameEscapeRef.current = false
    renameSubmittingRef.current = false
    setRenamingValue(item.name ?? '')
    setRenamingTarget({ kind, id: item.id, originalName: item.name ?? '', item })
  }

  function finishInlineRename(target, commit, restoreFocus = true) {
    if (!target) return
    if (!commit) {
      if (restoreFocus) pendingFocusTargetRef.current = { kind: target.kind, id: target.id }
      setRenamingTarget(null)
      setRenamingValue('')
      return
    }
    if (renameSubmittingRef.current) return
    renameSubmittingRef.current = true
    const trimmed = renamingValue.trim()
    if (restoreFocus) pendingFocusTargetRef.current = { kind: target.kind, id: target.id }
    setRenamingTarget(null)
    setRenamingValue('')
    if (!trimmed || trimmed === target.originalName) {
      return
    }
    if (target.kind === 'section') {
      void submit({ action: 'saveSection', id: target.id, name: trimmed })
    } else if (target.kind === 'bot') {
      void submit({ action: 'updateBot', botId: target.id, name: trimmed })
    } else if (target.kind === 'group' && typeof resolvedUpdateGroup === 'function') {
      setInlineError('')
      void Promise.resolve(resolvedUpdateGroup(target.id, { name: trimmed })).catch(err => {
        if (!mountedRef.current) return
        setInlineError(err?.code || 'failedAction')
      })
    }
  }

  function moveSectionByOffset(sectionId, delta) {
    if (readOnly) return
    const ids = sortedSections.map(s => s.id)
    const idx = ids.indexOf(sectionId)
    const nextIdx = idx + delta
    if (idx === -1 || nextIdx < 0 || nextIdx >= ids.length) return
    const [moved] = ids.splice(idx, 1)
    ids.splice(nextIdx, 0, moved)
    void submit({ action: 'reorderSections', ids })
  }

  function reorderSectionRelative(sourceId, targetId, position) {
    if (readOnly || !sourceId || !targetId || sourceId === targetId) return
    const ids = sortedSections.map(s => s.id).filter(id => id !== sourceId)
    const targetIdx = ids.indexOf(targetId)
    if (targetIdx === -1) return
    const insertIdx = position === 'after' ? targetIdx + 1 : targetIdx
    ids.splice(insertIdx, 0, sourceId)
    void submit({ action: 'reorderSections', ids })
  }

  function readDragData(event) {
    if (dragPayload) return dragPayload
    const raw = event?.dataTransfer?.getData?.('application/x-omnimux-sidebar')
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw)
      if (parsed && (parsed.kind === 'bot' || parsed.kind === 'group' || parsed.kind === 'section') && typeof parsed.id === 'string') {
        return parsed
      }
    } catch (err) {
      console.debug?.('omnimux-bots: invalid drag payload', err?.message)
      return null
    }
    return null
  }

  function handleDragStartEntry(event, payload) {
    if (readOnly) return
    setDragPayload(payload)
    try {
      event.dataTransfer?.setData?.('application/x-omnimux-sidebar', JSON.stringify(payload))
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
    } catch (err) {
      console.debug?.('omnimux-bots: drag dataTransfer unavailable', err?.message)
    }
  }

  function handleDragEndEntry() {
    setDragPayload(null)
    setDropTarget(null)
  }

  function handleEntryDragOver(event, targetEntry) {
    const payload = readDragData(event)
    if (!payload || payload.kind === 'section' || readOnly) return
    const sourceKey = `${payload.kind}:${payload.id}`
    const targetKey = sidebarEntryKey(targetEntry)
    if (!targetKey || sourceKey === targetKey) return
    event.preventDefault()
    event.stopPropagation()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    const rect = event.currentTarget?.getBoundingClientRect?.()
    const clientY = Number(event.clientY)
    const isAfter = rect && rect.height > 0 && Number.isFinite(clientY)
      ? (clientY - rect.top) >= rect.height / 2
      : false
    const position = isAfter ? 'after' : 'before'
    if (dropTarget?.kind !== 'entry' || dropTarget.key !== targetKey || dropTarget.position !== position) {
      setDropTarget({ kind: 'entry', key: targetKey, position })
    }
  }

  function handleEntryDrop(event, targetEntry) {
    const payload = readDragData(event)
    const prevPos = dropTarget?.kind === 'entry' && dropTarget.key === sidebarEntryKey(targetEntry) ? dropTarget.position : undefined
    setDropTarget(null)
    setDragPayload(null)
    if (!payload || payload.kind === 'section' || readOnly) return
    const sourceKey = `${payload.kind}:${payload.id}`
    const targetKey = sidebarEntryKey(targetEntry)
    if (!targetKey || sourceKey === targetKey) return
    event.preventDefault()
    event.stopPropagation()

    const rect = event.currentTarget?.getBoundingClientRect?.()
    const clientY = Number(event.clientY)
    const isAfter = rect && rect.height > 0 && Number.isFinite(clientY)
      ? (clientY - rect.top) >= rect.height / 2
      : prevPos === 'after'

    const visibleKeys = allVisibleEntries.map(sidebarEntryKey)
    const prevView = sidebarView
    const prevOrder = manualOrder
    const nextOrder = reorderEntryKeys(visibleKeys, manualOrder, sourceKey, targetKey, isAfter ? 'after' : 'before')
    setManualOrder(nextOrder)
    writeManualEntryOrder(typeof window !== 'undefined' ? window : undefined, nextOrder)

    const targetSectionId = targetEntry.kind === 'bot' ? (targetEntry.bot.sectionId ?? null) : (targetEntry.room.sectionId ?? null)
    let didMoveSection = false
    let forwardMoveSucceeded = false
    let movedFromSectionId = null
    let sectionMovePromise = null
    const markForwardDone = () => { forwardMoveSucceeded = true }
    if (payload.kind === 'bot') {
      const bot = botsById.get(payload.id)
      const currentSectionId = bot ? (bot.sectionId ?? null) : null
      if (bot && currentSectionId !== targetSectionId) {
        didMoveSection = true
        movedFromSectionId = currentSectionId
        sectionMovePromise = moveBotToSection(bot, targetSectionId, markForwardDone)
      }
    } else if (payload.kind === 'group') {
      const room = rooms.find(r => r.id === payload.id)
      const currentSectionId = room ? (room.sectionId ?? null) : null
      if (room && currentSectionId !== targetSectionId) {
        didMoveSection = true
        movedFromSectionId = currentSectionId
        sectionMovePromise = moveGroupToSection(room, targetSectionId, markForwardDone)
      }
    }

    if (prevView.sortBy !== 'manual') {
      const nextView = { ...prevView, sortBy: 'manual' }
      setSidebarView(nextView)
      writeSidebarView(typeof window !== 'undefined' ? window : undefined, nextView)
      showToast(t('switchedToManualSort'), t('undoAction'), () => {
        setSidebarView(curr => {
          const restored = { ...curr, sortBy: prevView.sortBy }
          writeSidebarView(typeof window !== 'undefined' ? window : undefined, restored)
          return restored
        })
        setManualOrder(prevOrder)
        writeManualEntryOrder(typeof window !== 'undefined' ? window : undefined, prevOrder)
        if (didMoveSection && !readOnlyRef.current) {
          let undoCmd = null
          if (payload.kind === 'bot') {
            undoCmd = { action: 'setFlags', botId: payload.id, sectionId: movedFromSectionId }
          } else if (payload.kind === 'group') {
            if (movedFromSectionId) {
              undoCmd = { action: 'saveSection', id: movedFromSectionId, add: [payload.id] }
            } else if (targetSectionId) {
              undoCmd = { action: 'saveSection', id: targetSectionId, remove: [payload.id] }
            }
          }
          if (undoCmd) {
            void Promise.resolve(sectionMovePromise).then(() => {
              if (!forwardMoveSucceeded || readOnlyRef.current) return
              void Promise.resolve().then(() => run(undoCmd)).catch(err => {
                if (!mountedRef.current) return
                setInlineError(err?.code ?? 'internal')
              })
            })
          }
        }
      })
    }
  }

  function handleSectionDragOver(event, secId) {
    const payload = readDragData(event)
    if (!payload || readOnly) return
    if (payload.kind === 'section' && payload.id === secId) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    if (payload.kind === 'section') {
      const rect = event.currentTarget?.getBoundingClientRect?.()
      const clientY = Number(event.clientY)
      const isAfter = rect && rect.height > 0 && Number.isFinite(clientY)
        ? (clientY - rect.top) >= rect.height / 2
        : false
      const position = isAfter ? 'after' : 'before'
      if (dropTarget?.kind !== 'section' || dropTarget.id !== secId || dropTarget.position !== position) {
        setDropTarget({ kind: 'section', id: secId, position })
      }
      return
    }
    if (dropTarget?.kind !== 'section' || dropTarget.id !== secId || dropTarget.position !== 'inside') {
      setDropTarget({ kind: 'section', id: secId, position: 'inside' })
    }
  }

  function handleSectionDrop(event, secId) {
    const payload = readDragData(event)
    setDropTarget(null)
    setDragPayload(null)
    if (!payload || readOnly) return
    event.preventDefault()
    event.stopPropagation()
    if (payload.kind === 'section') {
      const rect = event.currentTarget?.getBoundingClientRect?.()
      const clientY = Number(event.clientY)
      const isAfter = rect && rect.height > 0 && Number.isFinite(clientY)
        ? (clientY - rect.top) >= rect.height / 2
        : dropTarget?.position === 'after'
      reorderSectionRelative(payload.id, secId, isAfter ? 'after' : 'before')
      return
    }
    if (payload.kind === 'bot') {
      const bot = botsById.get(payload.id)
      moveBotToSection(bot, secId)
      return
    }
    if (payload.kind === 'group') {
      const room = rooms.find(r => r.id === payload.id)
      moveGroupToSection(room, secId)
    }
  }

  function handleUngroupedDragOver(event) {
    const payload = readDragData(event)
    if (!payload || payload.kind === 'section' || readOnly) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    if (dropTarget?.kind !== 'ungrouped') setDropTarget({ kind: 'ungrouped' })
  }

  function handleUngroupedDrop(event) {
    const payload = readDragData(event)
    setDropTarget(null)
    setDragPayload(null)
    if (!payload || payload.kind === 'section' || readOnly) return
    event.preventDefault()
    event.stopPropagation()
    if (payload.kind === 'bot') {
      const bot = botsById.get(payload.id)
      moveBotToSection(bot, null)
      return
    }
    if (payload.kind === 'group') {
      const room = rooms.find(r => r.id === payload.id)
      moveGroupToSection(room, null)
    }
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
      firstRun: true,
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
    const entryKey = sidebarEntryKey(entry)
    const entryDropPos = dropTarget?.kind === 'entry' && dropTarget.key === entryKey ? dropTarget.position : undefined
    if (entry.kind === 'group') {
      const room = entry.room
      const isCurrentRoom = isRoomActive && (activeRoomId ? activeRoomId === room.id : rooms[0]?.id === room.id)
      const isRenaming = renamingTarget?.kind === 'group' && renamingTarget.id === room.id
      return <GroupRow
        key={`room:${room.id}`}
        room={room}
        roomRow={roomRowById.get(room.id)}
        botsById={botsById}
        snapshot={snapshot}
        isCurrentRoom={isCurrentRoom}
        readOnly={readOnly}
        canRename={canRenameGroup}
        isRenaming={isRenaming}
        renamingValue={isRenaming ? renamingValue : ''}
        renameInputRef={isRenaming ? renameInputRef : undefined}
        onRenameChange={setRenamingValue}
        onRenameCommit={restore => {
          if (renameEscapeRef.current || renameSubmittingRef.current) {
            renameEscapeRef.current = false
            return
          }
          finishInlineRename(renamingTarget, true, restore)
        }}
        onRenameCancel={() => {
          renameEscapeRef.current = true
          finishInlineRename(renamingTarget, false, true)
        }}
        onRequestRename={target => startInlineRename('group', target)}
        dropPosition={entryDropPos}
        onEntryDragOver={event => handleEntryDragOver(event, entry)}
        onEntryDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setDropTarget(prev => (prev?.kind === 'entry' && prev.key === entryKey ? null : prev))
          }
        }}
        onEntryDrop={event => handleEntryDrop(event, entry)}
        openRoom={openRoom}
        onContextMenu={openGroupContextMenu}
        onDragStartEntry={handleDragStartEntry}
        onDragEndEntry={handleDragEndEntry}
        onHoverEnter={handleRowHoverEnter}
        onHoverLeave={handleRowHoverLeave}
        onDismissHover={dismissHoverCard}
        t={t}
      />
    }
    const bot = entry.bot
    const isRenaming = renamingTarget?.kind === 'bot' && renamingTarget.id === bot.id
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
      waitingEntry={waiting?.[bot.id]}
      searchQuery={normalizedQuery}
      foldOverride={botFoldMap[bot.id]}
      onSetFoldOverride={setBotFoldOverride}
      hideIdleTasks={sidebarView.hideIdleTasks}
      isRenaming={isRenaming}
      renamingValue={isRenaming ? renamingValue : ''}
      renameInputRef={isRenaming ? renameInputRef : undefined}
      onRenameChange={setRenamingValue}
      onRenameCommit={restore => {
        if (renameEscapeRef.current || renameSubmittingRef.current) {
          renameEscapeRef.current = false
          return
        }
        finishInlineRename(renamingTarget, true, restore)
      }}
      onRenameCancel={() => {
        renameEscapeRef.current = true
        finishInlineRename(renamingTarget, false, true)
      }}
      onRequestRename={target => startInlineRename('bot', target)}
      dropPosition={entryDropPos}
      onEntryDragOver={event => handleEntryDragOver(event, entry)}
      onEntryDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setDropTarget(prev => (prev?.kind === 'entry' && prev.key === entryKey ? null : prev))
        }
      }}
      onEntryDrop={event => handleEntryDrop(event, entry)}
      openSession={openSession}
      onContextMenu={openBotContextMenu}
      onDragStartEntry={handleDragStartEntry}
      onDragEndEntry={handleDragEndEntry}
      onHoverEnter={handleRowHoverEnter}
      onHoverLeave={handleRowHoverLeave}
      onDismissHover={dismissHoverCard}
      createTask={onCreated => setForm({ kind: 'createTask', botId: bot.id, onCreated })}
    />
  }

  const showSearchBar = ready && totalEntries > 0 && (searchOpen || normalizedQuery.length > 0)
  const Chevron = expanded ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular

  if (botsHidden) {
    return <div className="omx-bots-tree-stack" data-omnimux-bots-hidden="true" data-omnimux-bots-collapsed="true">
      <div className="omx-bots-hidden-fallback">
        <Button size="xs" variant="ghost" onClick={handleRestoreBots}>{t('showBotsSection')}</Button>
      </div>
      {toastState && createPortalSafe(
        <div className="omx-bot-toast" role="status" aria-live="polite" data-interactive={toastState.actionLabel ? 'true' : undefined}>
          <span>{toastState.message}</span>
          {toastState.actionLabel && (
            <Button size="xs" variant="ghost" className="omx-bot-toast-action" onClick={() => {
              if (copyTimerRef.current) {
                clearTimeout(copyTimerRef.current)
                copyTimerRef.current = null
              }
              const fn = toastState.onAction
              setToastState(null)
              fn?.()
            }}>{toastState.actionLabel}</Button>
          )}
        </div>,
        document.body,
      )}
    </div>
  }

  const onboardMascots = [
    { id: 'm-1', color: 'orange', avatar: { variant: 'classic', accessory: 'antenna', eye: 'pill' } },
    { id: 'm-2', color: 'green', avatar: { variant: 'chubby', eye: 'happy' } },
    { id: 'm-3', color: 'blue', avatar: { variant: 'cat', eye: 'curious' } },
  ]

  return <div className="omx-bots-tree-stack" data-omnimux-bots-hidden="false" data-omnimux-bots-collapsed={expanded ? 'false' : 'true'}>
    <section className="omx-bots-tree" aria-label={t('sidebarTitle')}>
    <div className="omx-bot-line omx-bots-header-line" onContextMenu={openBotsSectionContextMenu}>
      <button /* exempt-ui01: sidebar section header matches native workspace row geometry with dsw tokens */ type="button" className="omx-bot-group" title={t(expanded ? 'collapse' : 'expand', { name: t('sidebarTitle') })} aria-expanded={expanded} aria-controls={contentId} onClick={() => setExpanded(!expanded)}>
        {!expanded && <Chevron size={12} aria-hidden="true" />}
        <span className="omx-bot-row-name">{t('sidebarTitle')}</span>
      </button>
      {ready && expanded && !showSearchBar && visibleFoldableBots.length > 0 && (
        <IconButton
          variant="ghost"
          size="xs"
          className="omx-bots-collapse-all"
          data-omx-collapse-all="true"
          title={t(allBotsCollapsed ? 'expandAllBots' : 'collapseAllBots')}
          aria-label={t(allBotsCollapsed ? 'expandAllBots' : 'collapseAllBots')}
          onClick={handleToggleCollapseAll}
        >
          {allBotsCollapsed ? <ExpandAllGlyph size={14} /> : <CollapseAllGlyph size={14} />}
        </IconButton>
      )}
      <span className="omx-bots-header-spacer" aria-hidden="true" />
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
          setOptionsMenuOpen(false)
          setAttentionOpen(prev => !prev)
        }}
      >
        <span>{t('attentionTitle')}</span>
        <Badge size="sm" variant="warning" count={attention.length} />
      </Button>}
      {ready && totalEntries > 0 && (
        <span className="omx-bots-options-wrap" data-revealed={optionsMenuOpen || activeFilterCount > 0 ? 'true' : undefined}>
          <IconButton
            ref={optionsBtnRef}
            variant="ghost"
            size="xs"
            className="omx-bots-options-toggle"
            data-omx-options-toggle="true"
            data-active={optionsMenuOpen || activeFilterCount > 0 ? 'true' : undefined}
            title={activeFilterCount > 0 ? t('sidebarOptionsActive', { count: activeFilterCount }) : t('sidebarOptions')}
            aria-label={activeFilterCount > 0 ? t('sidebarOptionsActive', { count: activeFilterCount }) : t('sidebarOptions')}
            aria-haspopup="menu"
            aria-expanded={optionsMenuOpen}
            onClick={() => {
              setCreateMenuOpen(false)
              setAttentionOpen(false)
              setExpanded(true)
              setOptionsMenuOpen(prev => !prev)
            }}
          >
            <SlidersGlyph size={14} />
            {activeFilterCount > 0 && <span className="omx-bots-options-dot" aria-hidden="true" />}
          </IconButton>
        </span>
      )}
      {ready && totalEntries > 0 && (
        <IconButton
          ref={searchBtnRef}
          variant="ghost"
          size="xs"
          className="omx-bots-search-toggle"
          data-omx-search-toggle="true"
          data-active={searchOpen ? 'true' : undefined}
          title={t('sidebarSearchToggle')}
          aria-label={t('sidebarSearchToggle')}
          aria-expanded={searchOpen}
          onClick={() => {
            setCreateMenuOpen(false)
            setOptionsMenuOpen(false)
            setAttentionOpen(false)
            setExpanded(true)
            setSearchOpen(prev => {
              const next = !prev
              if (!next) setSearchQuery('')
              return next
            })
          }}
        >
          <IconSearchOutlineRegular size={16} />
        </IconButton>
      )}
      <IconButton
        ref={createBtnRef}
        variant="ghost"
        size="xs"
        className="omx-bots-create-trigger"
        data-has-alert={ready && privateArchives.length > 0 ? 'true' : undefined}
        title={t('createMenu')}
        aria-label={t('createMenu')}
        aria-haspopup="menu"
        aria-expanded={createMenuOpen}
        disabled={!ready}
        onClick={handleToggleCreateMenu}
      >
        <IconPlusOutlineRegular size={16} />
      </IconButton>
    </div>

    <div
      ref={botsScrollRef}
      id={contentId}
      className="omx-bots-scroll"
      data-drop-ungrouped={dropTarget?.kind === 'ungrouped' ? 'true' : undefined}
      onDragOver={event => {
        if (event.target?.closest?.('.omx-bot-section-block')) return
        handleUngroupedDragOver(event)
      }}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setDropTarget(prev => (prev?.kind === 'ungrouped' ? null : prev))
        }
      }}
      onDrop={event => {
        if (event.target?.closest?.('.omx-bot-section-block')) return
        handleUngroupedDrop(event)
      }}
      hidden={!expanded}
    >
      {showSearchBar && (
        <div className="omx-bots-search-wrap" data-active={normalizedQuery.length > 0 ? 'true' : 'false'}>
          <InputField
            ref={searchInputRef}
            className="omx-bots-search-input"
            type="search"
            aria-label={t('sidebarSearchPlaceholder')}
            placeholder={t('sidebarSearchPlaceholder')}
            value={searchQuery}
            onChange={event => setSearchQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Escape' || isImeComposing(event)) return
              event.preventDefault()
              event.stopPropagation()
              setSearchQuery('')
              setSearchOpen(false)
              searchBtnRef.current?.focus?.()
            }}
          />
          {searchQuery.length > 0 && (
            <IconButton
              size="xs"
              variant="ghost"
              className="omx-bots-search-clear"
              aria-label={t('sidebarSearchClear')}
              title={t('sidebarSearchClear')}
              onMouseDown={event => event.preventDefault()}
              onClick={() => {
                setSearchQuery('')
                searchInputRef.current?.focus?.()
              }}
            >
              <IconCloseOutline16 size={12} />
            </IconButton>
          )}
        </div>
      )}
      {phase === 'loading' && <p className="omx-bot-caption" role="status">{t('loading')}</p>}
      {phase === 'error' && <div className="omx-bot-line"><p className="omx-bot-caption" role="status">{t('unavailable')}</p>
        <Button size="xs" variant="ghost" onClick={refresh}>{t('retry')}</Button></div>}

      {ready && totalEntries === 0 && <div className="omx-bot-onboard-card" onContextMenu={openBotsSectionContextMenu}>
        <div className="omx-bot-onboard-head">
          <span className="omx-bot-onboard-title">{t('emptyCardTitle')}</span>
          <span className="omx-bot-onboard-mascots" aria-hidden="true">
            {onboardMascots.map(m => (
              <span key={m.id} className="omx-bot-onboard-mascot" data-color={m.color}>
                <BotAvatar bot={m} size={15} />
              </span>
            ))}
          </span>
        </div>
        <p className="omx-bot-onboard-desc">{t('emptyCardDesc')}</p>
        <div className="omx-bot-onboard-actions">
          <Button
            size="sm"
            variant="primary"
            disabled={!firstWorkspaceId || cmdBusy || readOnly}
            loading={cmdBusy}
            onClick={handleCreateDefaultMain}
          >
            {t('createMainShort')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={cmdBusy || readOnly}
            onClick={() => setForm({ kind: 'createBot' })}
          >
            {t('customCreateShort')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            title={t('skipBotsHint')}
            onClick={handleHideBots}
          >
            {t('skipBots')}
          </Button>
        </div>
        <div className="omx-bot-onboard-template-row">
          <Button
            size="sm"
            variant="secondary"
            className="omx-bot-onboard-template-btn"
            disabled={cmdBusy || readOnly}
            onClick={() => setForm({ kind: 'templates' })}
          >
            {t('createFromTemplate')}
          </Button>
        </div>
        {!firstWorkspaceId && <p className="omx-bot-caption">{t('needWorkspace')}</p>}
      </div>}

      {ready && totalEntries > 0 && visibleTotal === 0 && totalHiddenByFilter > 0 && !normalizedQuery && (
        <div className="omx-bot-filter-empty" role="status">
          <span>{t('filterEmptyTitle')}</span>
          <Button size="xs" variant="secondary" onClick={handleClearFilters}>{t('clearFilters')}</Button>
        </div>
      )}

      {ready && totalEntries > 0 && arrangedSections.map(({ sec, secBots, secRooms, entries: secEntries }, secIndex) => {
        if ((normalizedQuery || sidebarView.hideIdleBots) && secEntries.length === 0) return null
        const isCollapsed = normalizedQuery ? false : (collapsedMap[sec.id] ?? Boolean(sec.collapsed))
        const isRenaming = renamingTarget?.kind === 'section' && renamingTarget.id === sec.id
        const SecChevron = isCollapsed ? IconChevronRightOutlineRegular : IconChevronDownOutlineRegular
        const sectionDropPos = dropTarget?.kind === 'section' && dropTarget.id === sec.id ? dropTarget.position : undefined

        const pileBots = []
        const seenBotIds = new Set()
        for (const b of secBots) {
          if (seenBotIds.has(b.id)) continue
          seenBotIds.add(b.id)
          if (pileBots.length < 3) pileBots.push(b)
        }
        for (const r of secRooms) {
          for (const memberId of r.members ?? []) {
            const memberBot = botsById.get(memberId)
            if (!memberBot || seenBotIds.has(memberBot.id)) continue
            seenBotIds.add(memberBot.id)
            if (pileBots.length < 3) pileBots.push(memberBot)
          }
        }
        const extraPileCount = Math.max(0, seenBotIds.size - pileBots.length)
        const seenApprovalIds = new Set()
        const seenPausedIds = new Set()
        let fallbackUrgentBots = 0
        for (const b of secBots) {
          let botMatchedItem = false
          for (const a of approvals) {
            if (a.botId === b.id) {
              botMatchedItem = true
              seenApprovalIds.add(a.id)
            }
          }
          for (const p of pausedWorks) {
            if (p.from === b.id || p.to === b.id) {
              botMatchedItem = true
              seenPausedIds.add(p.id)
            }
          }
          const st = botStatus(statuses?.get?.(b.sessionId))
          const activityPending = botActivity?.[b.id]?.pendingApprovalCount ?? 0
          if (!botMatchedItem && (st === 'waitingApproval' || activityPending > 0)) {
            fallbackUrgentBots += activityPending > 0 ? activityPending : 1
          }
        }
        for (const r of secRooms) {
          for (const a of approvalsForRoom(snapshot, r.id)) {
            seenApprovalIds.add(a.id)
          }
          for (const p of pausedWorksForRoom(snapshot, r.id)) {
            seenPausedIds.add(p.id)
          }
        }
        const secPendingCount = seenApprovalIds.size + seenPausedIds.size + fallbackUrgentBots
        const secHasPending = secPendingCount > 0
        const secHasRunning = !secHasPending && (
          secBots.some(b => (
            botStatus(statuses?.get?.(b.sessionId)) === 'running'
            || (botActivity?.[b.id]?.runningTaskCount ?? 0) > 0
            || (b.tasks ?? []).some(task => task.status === 'running')
          ))
          || secRooms.some(r => activeSpeakersForRoom(snapshot, r.id).length > 0)
        )

        return <div
          key={sec.id}
          className="omx-bot-section-block"
          data-section-id={sec.id}
          data-color={sec.color || undefined}
          data-collapsed={isCollapsed ? 'true' : 'false'}
          data-drop-position={sectionDropPos}
          onDragOver={event => handleSectionDragOver(event, sec.id)}
          onDragLeave={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              setDropTarget(prev => (prev?.kind === 'section' && prev.id === sec.id ? null : prev))
            }
          }}
          onDrop={event => handleSectionDrop(event, sec.id)}
        >
          <div
            className="omx-bot-section-head"
            draggable={!readOnly && !isRenaming}
            onDragStart={readOnly || isRenaming ? undefined : event => handleDragStartEntry(event, { kind: 'section', id: sec.id })}
            onDragEnd={handleDragEndEntry}
            onContextMenu={event => openSectionContextMenu(event, sec, secIndex)}
          >
            {isRenaming ? (
              <div className="omx-bot-section-rename-wrap">
                {sec.color && <span className="omx-bot-section-dot" data-color={sec.color} aria-hidden="true" />}
                <InputField
                  ref={renameInputRef}
                  className="omx-bot-section-rename-input"
                  aria-label={t('inlineRenameLabel')}
                  maxLength={SECTION_NAME_MAX}
                  value={renamingValue}
                  onChange={event => setRenamingValue(event.target.value)}
                  onKeyDown={event => {
                    if (isImeComposing(event)) return
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      event.stopPropagation()
                      finishInlineRename(renamingTarget, true, true)
                    } else if (event.key === 'Escape') {
                      event.preventDefault()
                      event.stopPropagation()
                      renameEscapeRef.current = true
                      finishInlineRename(renamingTarget, false, true)
                    }
                  }}
                  onBlur={() => {
                    if (renameEscapeRef.current || renameSubmittingRef.current) {
                      renameEscapeRef.current = false
                      return
                    }
                    finishInlineRename(renamingTarget, true, false)
                  }}
                />
              </div>
            ) : (
              <button /* exempt-ui01: sidebar section header matches native workspace row geometry with dsw tokens */ type="button"
                className="omx-bot-section-toggle"
                aria-expanded={!isCollapsed}
                onClick={() => toggleSection(sec, isCollapsed)}
                onKeyDown={event => {
                  if (readOnly) return
                  if (event.key === 'F2') {
                    event.preventDefault()
                    event.stopPropagation()
                    startInlineRename('section', sec)
                  } else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
                    event.preventDefault()
                    event.stopPropagation()
                    moveSectionByOffset(sec.id, event.key === 'ArrowUp' ? -1 : 1)
                  }
                }}
              >
                <SecChevron size={11} aria-hidden="true" />
                {sec.color && <span className="omx-bot-section-dot" data-color={sec.color} aria-hidden="true" />}
                <span className="omx-bot-row-name">{sec.name}</span>
                {isCollapsed && pileBots.length > 0 && (
                  <span className="omx-bot-section-pile" aria-hidden="true">
                    {pileBots.map(b => (
                      <span key={b.id} className="omx-bot-section-pile-item">
                        <BotAvatar bot={b} size={16} />
                      </span>
                    ))}
                    {extraPileCount > 0 && (
                      <span className="omx-bot-section-pile-more" title={t('moreMembersCount', { count: extraPileCount })}>{`+${extraPileCount}`}</span>
                    )}
                  </span>
                )}
                {secPendingCount > 0 && (
                  <span
                    className="omx-bot-urgent-badge"
                    data-section-urgent={sec.id}
                    title={t('sidebarPendingCount', { count: secPendingCount })}
                    aria-label={t('sidebarPendingCount', { count: secPendingCount })}
                  >
                    {secPendingCount}
                  </span>
                )}
                {isCollapsed && (secHasPending || secHasRunning) && (
                  <span
                    className="omx-bot-status-dot"
                    data-state={secHasPending ? 'waitingApproval' : 'running'}
                    role="img"
                    aria-label={t(secHasPending ? 'collapsedPendingSummary' : 'collapsedRunningSummary')}
                    title={t(secHasPending ? 'collapsedPendingSummary' : 'collapsedRunningSummary')}
                  />
                )}
                <span className="omx-bot-section-count">{secEntries.length}</span>
              </button>
            )}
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

      {ready && totalEntries > 0 && sortedSections.length > 0 && arrangedUngrouped.visible.length > 0 && (
        <div className="omx-bot-ungrouped-label">{t('ungrouped')}</div>
      )}

      {ready && totalEntries > 0 && arrangedUngrouped.visible.map(renderUnifiedEntry)}
      {ready && totalEntries > 0 && normalizedQuery.length > 0 && matchingBots.length === 0 && matchingRooms.length === 0 && (
        <p className="omx-bot-caption" role="status">{t('sidebarSearchEmpty')}</p>
      )}
      {ready && totalEntries > 0 && visibleTotal > 0 && totalHiddenByFilter > 0 && (
        <div className="omx-bot-filter-hint" role="status">
          <span>{t('hiddenBotsHint', { count: totalHiddenByFilter })}</span>
          <Button size="xs" variant="ghost" className="omx-bot-filter-hint-btn" onClick={handleClearFilters}>{t('showAllBots')}</Button>
        </div>
      )}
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
        <Button
          size="sm"
          variant="ghost"
          role="menuitem"
          className="omx-bot-create-item"
          aria-label={t('createSection')}
          leadingIcon={<IconProjectAddOutlineRegular size={14} />}
          disabled={!ready || readOnly || totalEntries === 0}
          onClick={() => {
            setCreateMenuOpen(false)
            setExpanded(true)
            setForm({ kind: 'createSection' })
          }}
        >
          {t('createSection')}
        </Button>
        <div className="omx-bot-ctx-sep" role="separator" />
        <Button
          size="sm"
          variant="ghost"
          role="menuitem"
          className="omx-bot-create-item"
          aria-label={t('teamSettings')}
          title={privateArchives.length > 0 ? `${t('teamSettings')} (${privateArchives.length})` : t('teamSettings')}
          leadingIcon={<IconSettingsOutlineRegular size={14} />}
          disabled={!ready}
          onClick={() => {
            setCreateMenuOpen(false)
            setForm({ kind: 'teamSettings' })
          }}
        >
          <span>{t('teamSettings')}</span>
          {ready && privateArchives.length > 0 && (
            <Badge size="sm" variant="warning" className="omx-team-archives-badge">{privateArchives.length}</Badge>
          )}
        </Button>
      </div>,
    )}

    <BotHoverCard
      open={Boolean(hoverCard && (hoveredBot || hoveredRoom))}
      anchorEl={hoverCard?.anchorEl ?? null}
      kind={hoverCard?.kind ?? 'bot'}
      bot={hoveredBot}
      isMain={hoveredBotMeta?.isMain ?? false}
      liveStatus={hoveredBotMeta?.liveStatus ?? 'idle'}
      statusLabel={hoveredRoomMeta ? hoveredRoomMeta.statusLabel : (hoveredBotMeta?.statusLabel ?? t('idle'))}
      activity={hoveredBotMeta?.activity}
      room={hoveredRoom}
      roomRow={hoveredRoomMeta?.roomRow}
      memberBots={hoveredRoomMeta?.memberBots ?? []}
      botsById={botsById}
      speakers={hoveredRoomMeta?.speakers ?? []}
      urgentCount={hoveredRoomMeta?.urgentCount ?? 0}
      onOpenMain={sessionId => openSession(sessionId)}
      onOpenRoom={roomId => openRoom?.(roomId)}
      onPointerEnter={handleCardHoverEnter}
      onPointerLeave={handleCardHoverLeave}
      onClose={dismissHoverCard}
      cardRef={hoverCardRef}
      t={t}
    />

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

    <BotSidebarOptionsMenu
      open={optionsMenuOpen}
      anchorRef={optionsBtnRef}
      view={sidebarView}
      onChangeView={handleUpdateView}
      onClearFilters={handleClearFilters}
      onClose={() => setOptionsMenuOpen(false)}
      t={t}
    />

    <SidebarContextMenu
      menu={contextMenu}
      sections={sortedSections}
      readOnly={readOnly}
      canDeleteGroup={typeof botsClient?.deleteGroup === 'function'}
      canRenameGroup={canRenameGroup}
      canRemoveMain={mainBotIds.length > 1}
      onClose={() => setContextMenu(null)}
      onRenameBot={bot => startInlineRename('bot', bot)}
      onRenameGroup={room => startInlineRename('group', room)}
      onHideBots={handleHideBots}
      onTogglePin={bot => {
        void submit({ action: 'setFlags', botId: bot.id, pinned: !bot.pinned })
      }}
      onMoveBotToSection={moveBotToSection}
      onMoveGroupToSection={moveGroupToSection}
      onNewTask={bot => setForm({ kind: 'createTask', botId: bot.id })}
      onToggleMain={(bot, nextMain) => {
        void submit({ action: 'setMain', botId: bot.id, main: nextMain })
      }}
      onStopBot={bot => {
        void submit({ action: 'stopBot', botId: bot.id })
      }}
      onCopyId={handleCopyId}
      onDeleteBot={bot => setDeleteBotTarget(bot)}
      onDeleteGroup={room => setDeleteGroupTarget(room)}
      onRenameSection={sec => startInlineRename('section', sec)}
      onNewBotInSection={sec => {
        setExpanded(true)
        setForm({ kind: 'createBot', defaultSectionId: sec.id })
      }}
      onChangeSectionColor={(sec, nextColor) => {
        void submit({ action: 'saveSection', id: sec.id, color: nextColor })
      }}
      onMoveSection={moveSectionByOffset}
      onDeleteSection={sec => setDeleteSectionTarget(sec)}
      t={t}
    />

    {toastState && createPortalSafe(
      <div className="omx-bot-toast" role="status" aria-live="polite" data-interactive={toastState.actionLabel ? 'true' : undefined}>
        <span>{toastState.message}</span>
        {toastState.actionLabel && (
          <Button size="xs" variant="ghost" className="omx-bot-toast-action" onClick={() => {
            if (copyTimerRef.current) {
              clearTimeout(copyTimerRef.current)
              copyTimerRef.current = null
            }
            const fn = toastState.onAction
            setToastState(null)
            fn?.()
          }}>{toastState.actionLabel}</Button>
        )}
      </div>,
      document.body,
    )}

    <CommandError t={t} code={cmdError || inlineError} details={cmdError ? cmdErrorDetails : undefined} dismiss={() => { dismissError(); setInlineError('') }} />

    {form?.kind === 'templates' && <BotTemplatesDialog
      open
      existingBots={bots}
      t={t}
      onSelectTemplate={tpl => setForm({
        kind: 'createBot',
        defaultSectionId: form.defaultSectionId || '',
        template: tpl,
      })}
      onCreateBlank={() => setForm({
        kind: 'createBot',
        defaultSectionId: form.defaultSectionId || '',
      })}
      onClose={() => setForm(undefined)}
    />}

    {form?.kind === 'createBot' && <BotFormModal
      open
      mode="create"
      defaultSectionId={form.defaultSectionId || ''}
      initialTemplate={form.template ?? null}
      onOpenTemplates={() => setForm({ kind: 'templates', defaultSectionId: form.defaultSectionId || '' })}
      onClearTemplate={() => setForm(prev => (prev ? { ...prev, template: null } : prev))}
      hasAnyBot={visibleBots.length > 0}
      bots={bots}
      rooms={rooms}
      workspaces={workspaceOptions}
      sections={sections}
      localAgents={localAgents}
      readCatalogs={readCatalogs}
      readLocalAgents={botsClient?.readLocalAgents}
      refreshLocalAgents={botsClient?.refreshLocalAgents}
      readLocalAgentModels={botsClient?.readLocalAgentModels}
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
      envProfiles={envProfiles}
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

    {deleteBotTarget && <DeleteBotConfirmModal
      open
      bot={deleteBotTarget}
      run={run}
      t={t}
      onClose={() => setDeleteBotTarget(undefined)}
      onDeleted={() => setDeleteBotTarget(undefined)}
    />}

    {deleteGroupTarget && typeof botsClient?.deleteGroup === 'function' && <DeleteGroupConfirmModal
      open
      room={deleteGroupTarget}
      deleteGroup={botsClient.deleteGroup}
      t={t}
      onClose={() => setDeleteGroupTarget(undefined)}
      onDeleted={() => setDeleteGroupTarget(undefined)}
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
