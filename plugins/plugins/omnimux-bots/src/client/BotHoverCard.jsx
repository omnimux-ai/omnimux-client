/**
 * Delayed L2 opaque hover preview card for Bots and Group rows in the sidebar.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */
import { useLayoutEffect, useState } from 'react'
import { Badge, IconButton, createPortalSafe } from 'dsh-ui-kit/controls'
import {
  IconAgentPresetOutlineRegular,
  IconTerminalOutlineRegular,
  IconUsersOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { BotAvatar } from './avatar-art.jsx'
import {
  HOVER_CARD_WIDTH,
  computeHoverCardPosition,
  formatFullRelativeTime,
} from './bot-hover-card.js'
import { formatGroupSubtitle } from './sidebar-order.js'

const GROUP_PREVIEW_MEMBER_LIMIT = 6

/**
 * Minimalist single-color Home glyph matching DSH outline stroke weight.
 */
export function HomeGlyph({ size = 15 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 7.2 8 2.6l5.5 4.6v6a.8.8 0 0 1-.8.8H3.3a.8.8 0 0 1-.8-.8v-6Z" />
      <path d="M6.2 14V9.6h3.6V14" />
    </svg>
  )
}

function readPreviewViewport() {
  return {
    width: typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800,
  }
}

function isLocalCliBot(bot) {
  const model = typeof bot?.model === 'string' ? bot.model.trim() : ''
  return model.startsWith('local-cli/') || model.startsWith('local-acp-') || model.startsWith('local-profile-')
}

/**
 * Render an L2 opaque hover preview card beside the hovered Bot or Group row.
 * Uses CSS spacing instead of middle-dot separators per DESIGN.md section 5.3.
 */
export function BotHoverCard({
  open,
  anchorEl,
  kind,
  bot,
  isMain = false,
  liveStatus = 'idle',
  statusLabel = '',
  activity,
  room,
  roomRow,
  memberBots = [],
  botsById,
  speakers = [],
  urgentCount = 0,
  onOpenMain,
  onOpenRoom,
  onPointerEnter,
  onPointerLeave,
  onClose,
  cardRef,
  t,
}) {
  const [pos, setPos] = useState({ top: 56, left: 248, width: HOVER_CARD_WIDTH })

  const activeId = kind === 'group' ? room?.id : bot?.id
  const botPreviewKey = kind === 'bot' ? `${bot?.id ?? ''}:${activity?.lastMessagePreview ?? ''}:${activity?.lastActivityAt ?? 0}:${liveStatus}` : ''
  const groupPreviewKey = kind === 'group' ? `${room?.id ?? ''}:${memberBots.length}:${roomRow?.lastRow?.ts ?? roomRow?.lastRow?.at ?? 0}:${roomRow?.lastRow?.text ?? ''}:${urgentCount}` : ''

  useLayoutEffect(() => {
    if (!open || !anchorEl) return undefined
    const measure = () => {
      const anchorRect = anchorEl.getBoundingClientRect?.()
      const cardRect = cardRef?.current?.getBoundingClientRect?.()
      setPos(computeHoverCardPosition(anchorRect, cardRect, readPreviewViewport()))
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [open, anchorEl, kind, activeId, cardRef, botPreviewKey, groupPreviewKey])

  if (!open) return null
  if (kind === 'bot' && !bot) return null
  if (kind === 'group' && !room) return null

  const cardStyle = {
    '--omnimux-bots-popover-top': `${pos.top}px`,
    '--omnimux-bots-popover-left': `${pos.left}px`,
    '--omnimux-bots-popover-width': `${pos.width}px`,
  }

  if (kind === 'group') {
    const shownMembers = memberBots.slice(0, GROUP_PREVIEW_MEMBER_LIMIT)
    const extraCount = Math.max(0, memberBots.length - shownMembers.length)
    const speakerIds = new Set((speakers ?? []).map(item => item?.botId).filter(Boolean))
    const lastTs = roomRow?.lastRow?.ts ?? roomRow?.lastRow?.at
    const fullAge = formatFullRelativeTime(lastTs, t)
    const { subtitle, urgent } = formatGroupSubtitle({
      room,
      roomRow,
      botsById: botsById ?? new Map(memberBots.map(m => [m.id, m])),
      speakers,
      urgentCount,
      t,
    })

    return createPortalSafe(
      <div
        ref={cardRef}
        className="omx-bot-hover-popover"
        role="region"
        aria-label={t('hoverCardLabel', { name: room.name })}
        data-hover-kind="group"
        style={cardStyle}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        onClick={event => event.stopPropagation()}
      >
        <div className="omx-hover-card-head">
          <span className="omx-hover-card-avatar omx-hover-card-group-icon" aria-hidden="true">
            <IconUsersOutlineRegular size={20} />
          </span>
          <div className="omx-hover-card-meta">
            <div className="omx-hover-card-title-row">
              <span className="omx-hover-card-name">{room.name}</span>
              <span className="omx-bot-role-tag">{t('memberCount', { count: memberBots.length })}</span>
            </div>
            <div className="omx-hover-card-status">
              {urgentCount > 0 || speakers.length > 0 ? (
                <span className="omx-bot-status-dot" data-state={urgentCount > 0 ? 'waitingApproval' : 'running'} aria-hidden="true" />
              ) : (
                <span className="omx-hover-status-ring" data-state="idle" aria-hidden="true" />
              )}
              <span>{statusLabel}</span>
            </div>
          </div>
          {onOpenRoom && (
            <IconButton
              size="xs"
              variant="ghost"
              className="omx-hover-home-btn"
              aria-label={t('hoverOpenGroup', { name: room.name })}
              title={t('hoverOpenGroup', { name: room.name })}
              onClick={event => {
                event.stopPropagation()
                onClose?.()
                onOpenRoom(room.id)
              }}
            >
              <HomeGlyph size={14} />
            </IconButton>
          )}
        </div>

        {shownMembers.length > 0 && (
          <div className="omx-hover-card-members">
            {shownMembers.map((member, idx) => {
              const speaking = speakerIds.has(member.id)
              return (
                <div key={`${member.id}-${idx}`} className="omx-hover-member-row">
                  <span className="omx-hover-member-avatar" data-color={member.color || 'green'}>
                    <BotAvatar bot={member} size={18} />
                  </span>
                  <span className="omx-hover-member-name">{member.name}</span>
                  {speaking && <span className="omx-bot-status-dot" data-state="running" aria-hidden="true" />}
                </div>
              )
            })}
            {extraCount > 0 && (
              <span className="omx-hover-member-more">{t('moreMembersCount', { count: extraCount })}</span>
            )}
          </div>
        )}

        {(fullAge || subtitle) && (
          <>
            <div className="omx-hover-card-divider" />
            <div className="omx-hover-card-body" data-urgent={urgent ? 'true' : undefined}>
              {fullAge && <span className="omx-hover-card-age">{fullAge}</span>}
              {subtitle && <span className="omx-hover-card-text">{subtitle}</span>}
            </div>
          </>
        )}
      </div>,
      document.body,
    )
  }

  const roleLabel = typeof bot.role === 'string' ? bot.role.trim() : ''
  const previewText = typeof activity?.lastMessagePreview === 'string' ? activity.lastMessagePreview.trim() : ''
  const instructionsPreview = typeof bot.instructions === 'string'
    ? bot.instructions.split(/\r?\n/u).map(line => line.trim()).find(Boolean) ?? ''
    : ''
  const bodyText = previewText || instructionsPreview
  const fullAge = formatFullRelativeTime(activity?.lastActivityAt, t)
  const localCli = isLocalCliBot(bot)
  const isActive = liveStatus && liveStatus !== 'idle' && liveStatus !== 'waiting'

  return createPortalSafe(
    <div
      ref={cardRef}
      className="omx-bot-hover-popover"
      role="region"
      aria-label={t('hoverCardLabel', { name: bot.name })}
      data-hover-kind="bot"
      style={cardStyle}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onMouseEnter={onPointerEnter}
      onMouseLeave={onPointerLeave}
      onClick={event => event.stopPropagation()}
    >
      <div className="omx-hover-card-head">
        <span className="omx-hover-card-avatar" data-color={bot.color || 'green'}>
          <BotAvatar bot={bot} size={32} />
        </span>
        <div className="omx-hover-card-meta">
          <div className="omx-hover-card-title-row">
            <span className="omx-hover-engine-icon" aria-hidden="true">
              {localCli ? <IconTerminalOutlineRegular size={13} /> : <IconAgentPresetOutlineRegular size={13} />}
            </span>
            <span className="omx-hover-card-name">{bot.name}</span>
            {isMain && <Badge variant="brand" size="sm" className="omx-bot-main-badge">{t('mainBotBadge')}</Badge>}
            {bot.private === true && <Badge variant="warning" size="sm" className="omx-bot-private-badge">{t('privacyBadge')}</Badge>}
            {roleLabel && <span className="omx-bot-role-tag">{roleLabel}</span>}
          </div>
          <div className="omx-hover-card-status">
            {isActive ? (
              <span className="omx-bot-status-dot" data-state={liveStatus} aria-hidden="true" />
            ) : (
              <span className="omx-hover-status-ring" data-state="idle" aria-hidden="true" />
            )}
            <span>{statusLabel}</span>
          </div>
        </div>
        {onOpenMain && bot.sessionId && (
          <IconButton
            size="xs"
            variant="ghost"
            className="omx-hover-home-btn"
            aria-label={t('hoverOpenMain', { name: bot.name })}
            title={t('hoverOpenMain', { name: bot.name })}
            onClick={event => {
              event.stopPropagation()
              onClose?.()
              onOpenMain(bot.sessionId)
            }}
          >
            <HomeGlyph size={14} />
          </IconButton>
        )}
      </div>

      {(fullAge || bodyText) && (
        <>
          <div className="omx-hover-card-divider" />
          <div className="omx-hover-card-body" data-urgent={liveStatus === 'waitingApproval' ? 'true' : undefined}>
            {fullAge && <span className="omx-hover-card-age">{fullAge}</span>}
            {bodyText && <span className="omx-hover-card-text">{bodyText}</span>}
          </div>
        </>
      )}
    </div>,
    document.body,
  )
}
