// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button, createPortalSafe } from 'dsh-ui-kit/controls'
import { IconChevronDownOutlineRegular, IconUsersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { containsNode, isImeComposing } from './a11y-helpers.js'
import { BotAvatar } from './avatar-art.jsx'
import { registerRoomReplyHandler } from './RoomMentionTrigger.jsx'
import { roomForComposerSession } from './store.js'

const EMPTY_SUB = () => () => {}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildLeadingMentionCandidates(members = [], allLabel = '所有人') {
  const allTokens = [allLabel, 'everyone', 'all']
    .map(token => String(token ?? '').trim())
    .filter(Boolean)
    .map(name => ({ name, isAll: true, member: null }))
  const memberTokens = (Array.isArray(members) ? members : [])
    .filter(m => m?.name && String(m.name).trim())
    .map(member => ({ name: String(member.name).trim(), isAll: false, member }))
  return [...allTokens, ...memberTokens].sort((a, b) => b.name.length - a.name.length)
}

/**
 * Resolves the effective leading audience from a room draft without mutating
 * Host mention routing semantics.
 */
export function resolveGroupDraftAudience(text, members = [], replyMode = 'everyone', allLabel = '所有人') {
  const source = typeof text === 'string' ? text : ''
  const candidates = buildLeadingMentionCandidates(members, allLabel)
  let cursor = 0
  let sawAll = false
  const seenIds = new Set()
  const matchedMembers = []

  while (cursor < source.length) {
    while (cursor < source.length && /\s/.test(source[cursor])) cursor += 1
    if (source[cursor] !== '@') break
    const afterAt = source.slice(cursor + 1)
    let matched = null
    for (const candidate of candidates) {
      const re = new RegExp(`^${escapeRegExp(candidate.name)}(?=$|[\\s,.，、。:：;；!！?？)）])`, 'i')
      const m = re.exec(afterAt)
      if (m) {
        matched = { candidate, length: m[0].length }
        break
      }
    }
    if (!matched) break
    if (matched.candidate.isAll) {
      sawAll = true
    } else if (matched.candidate.member && !seenIds.has(matched.candidate.member.id)) {
      seenIds.add(matched.candidate.member.id)
      matchedMembers.push(matched.candidate.member)
    }
    cursor += 1 + matched.length
    while (cursor < source.length && (source[cursor] === ',' || source[cursor] === '，')) cursor += 1
  }

  const prefixEnd = cursor
  if (sawAll) {
    return { kind: 'all', targets: [], prefixEnd }
  }
  if (matchedMembers.length > 0) {
    return { kind: 'members', targets: matchedMembers, prefixEnd }
  }
  if (replyMode === 'admin') {
    return { kind: 'admin-default', targets: [], prefixEnd: 0 }
  }
  return { kind: 'all', targets: [], prefixEnd: 0 }
}

/**
 * Replaces or strips leading @-mention tokens in draft text while preserving
 * the remainder of the user's message.
 */
export function applyLeadingReplyTarget(text, targetName, members = [], allLabel = '所有人') {
  const source = typeof text === 'string' ? text : ''
  const audience = resolveGroupDraftAudience(source, members, 'everyone', allLabel)
  const rest = source.slice(audience.prefixEnd).replace(/^\s+/, '')
  const cleanTarget = String(targetName ?? '').trim()
  if (!cleanTarget) return rest
  return rest ? `@${cleanTarget} ${rest}` : `@${cleanTarget} `
}

export function computeReplyPopoverPos(triggerEl, popoverEl) {
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800
  const width = Math.min(260, Math.max(200, vw - 16))
  const rect = triggerEl?.getBoundingClientRect?.() ?? { top: 420, bottom: 448, left: 16, right: 160 }
  const left = Math.max(8, Math.min(rect.left > 0 ? rect.left : 16, vw - width - 8))
  const measured = popoverEl?.offsetHeight > 0 ? popoverEl.offsetHeight : 0
  const estHeight = measured > 0 ? Math.min(measured, Math.max(120, vh - 16)) : 240
  const cardEl = triggerEl?.closest?.('[data-composer-card]')
  if (cardEl && typeof cardEl.getBoundingClientRect === 'function') {
    const cardRect = cardEl.getBoundingClientRect()
    const isZeroRect = cardRect.top === 0 && cardRect.bottom === 0
      && (!Number.isFinite(cardRect.height) || cardRect.height === 0)
      && (!Number.isFinite(cardRect.width) || cardRect.width === 0)
    if (Number.isFinite(cardRect.top) && !isZeroRect) {
      const cardBottom = Number.isFinite(cardRect.bottom)
        ? cardRect.bottom
        : cardRect.top + (Number.isFinite(cardRect.height) && cardRect.height > 0 ? cardRect.height : 120)
      const spaceAbove = cardRect.top
      const spaceBelow = vh - cardBottom
      const docEl = triggerEl?.ownerDocument?.documentElement
      const density = docEl?.getAttribute?.('data-omnimux-composer-density')
      const seat = cardEl.closest?.('[data-composer-seat]')
      const seatJustify = seat && typeof window?.getComputedStyle === 'function'
        ? window.getComputedStyle(seat)?.justifyContent
        : ''
      const isTopSeated = Boolean(cardEl.closest?.('[data-omnimux-starter-host]'))
        && !cardEl.closest?.('[data-omnimux-dock-open]')
        && !docEl?.hasAttribute?.('data-omnimux-split-compact')
        && density !== 'short'
        && density !== 'icon'
        && seatJustify !== 'flex-end'
      if (spaceBelow >= 160 && (isTopSeated || spaceBelow > spaceAbove)) {
        const belowTop = Math.max(8, Math.round(cardBottom + 6))
        const maxHeight = Math.min(280, Math.max(0, Math.floor(vh - belowTop - 8)))
        return { top: belowTop, left, width, maxHeight, placement: 'bottom' }
      }
    }
  }
  const aboveTop = rect.top - estHeight - 6
  const top = aboveTop >= 8 ? aboveTop : Math.max(8, Math.min((rect.bottom > 0 ? rect.bottom : 80) + 6, vh - estHeight - 8))
  const maxHeight = aboveTop >= 8
    ? Math.min(280, Math.max(0, Math.floor(rect.top - 14)))
    : Math.min(280, Math.max(0, Math.floor(vh - top - 8)))
  return { top, left, width, maxHeight, placement: aboveTop >= 8 ? 'top' : 'bottom' }
}

export function GroupReplyPicker({
  value = '',
  members = [],
  replyMode = 'everyone',
  adminId,
  disabled = false,
  readOnly = false,
  onSelectTarget,
  t,
  className = '',
}) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({ top: 320, left: 16, width: 220, maxHeight: 280, placement: 'top' })
  const triggerRef = useRef(null)
  const popoverRef = useRef(null)
  const listboxId = useId()

  const allLabel = t('mentionAllName')
  const audience = useMemo(
    () => resolveGroupDraftAudience(value, members, replyMode, allLabel),
    [value, members, replyMode, allLabel],
  )
  const adminMember = adminId ? members.find(m => m.id === adminId) : undefined
  const audienceLabel = audience.kind === 'members'
    ? audience.targets.map(m => `@${m.name}`).join(', ')
    : (audience.kind === 'admin-default'
        ? (adminMember?.name ? `@${adminMember.name}` : t('groupAdminBadge'))
        : t('replyPickerAll'))

  useEffect(() => {
    if (disabled || readOnly) setOpen(false)
  }, [disabled, readOnly])

  useLayoutEffect(() => {
    if (!open) return undefined
    const update = () => {
      const next = computeReplyPopoverPos(triggerRef.current, popoverRef.current)
      setPos(prev => (
        prev.top === next.top && prev.left === next.left && prev.width === next.width && prev.maxHeight === next.maxHeight && prev.placement === next.placement
          ? prev
          : next
      ))
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, members.length, replyMode])

  useEffect(() => {
    if (!open) return undefined
    const items = [...(popoverRef.current?.querySelectorAll?.('button:not([disabled])') ?? [])]
    items[0]?.focus?.()
    const onKeyDown = event => {
      if (isImeComposing(event)) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus?.()
        return
      }
      if (event.key === 'Tab') {
        setOpen(false)
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const list = [...(popoverRef.current?.querySelectorAll?.('button:not([disabled])') ?? [])]
        if (list.length === 0) return
        event.preventDefault()
        const idx = list.indexOf(popoverRef.current?.ownerDocument?.activeElement)
        const nextIdx = event.key === 'ArrowDown'
          ? (idx + 1 + list.length) % list.length
          : (idx - 1 + list.length) % list.length
        list[nextIdx]?.focus?.()
      }
    }
    const onPointerDown = event => {
      if (containsNode(popoverRef.current, event.target) || containsNode(triggerRef.current, event.target)) return
      setOpen(false)
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open])

  function pick(targetName) {
    setOpen(false)
    onSelectTarget?.(targetName)
  }

  const classes = ['omx-reply-picker-trigger', className].filter(Boolean).join(' ')
  const popoverStyle = {
    '--omnimux-bots-popover-top': `${pos.top}px`,
    '--omnimux-bots-popover-left': `${pos.left}px`,
    '--omnimux-bots-popover-width': `${pos.width}px`,
    '--omnimux-bots-popover-max-height': pos.maxHeight ? `${pos.maxHeight}px` : undefined,
  }

  return <>
    <Button
      ref={triggerRef}
      size="xs"
      variant="ghost"
      staticScale
      className={classes}
      data-omx-reply-picker="true"
      disabled={disabled || readOnly}
      aria-expanded={open}
      aria-haspopup="listbox"
      aria-controls={open ? listboxId : undefined}
      trailingIcon={<IconChevronDownOutlineRegular size={11} aria-hidden="true" />}
      onMouseDown={event => event.preventDefault()}
      onClick={() => {
        if (!open) setPos(computeReplyPopoverPos(triggerRef.current))
        setOpen(prev => !prev)
      }}
    >
      <span className="omx-reply-picker-label">{t('replyToLabel', { target: audienceLabel })}</span>
    </Button>

    {open && createPortalSafe(
      <div
        ref={popoverRef}
        id={listboxId}
        className="omx-reply-picker-popover"
        role="listbox"
        aria-label={t('replyPickerTitle')}
        data-placement={pos.placement}
        style={popoverStyle}
      >
        {replyMode === 'admin' ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              staticScale
              role="option"
              aria-selected={audience.kind === 'admin-default'}
              className="omx-reply-picker-option"
              onClick={() => pick('')}
            >
              <span className="omx-reply-picker-option-inner">
                {adminMember ? <BotAvatar bot={adminMember} size={18} /> : <IconUsersOutlineRegular size={14} aria-hidden="true" />}
                <span className="omx-reply-picker-option-name">{adminMember?.name ? `@${adminMember.name}` : t('groupAdminBadge')}</span>
                <span className="omx-bot-caption">{t('replyPickerAdminDefaultHint')}</span>
              </span>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              staticScale
              role="option"
              aria-selected={audience.kind === 'all'}
              className="omx-reply-picker-option"
              onClick={() => pick(allLabel)}
            >
              <span className="omx-reply-picker-option-inner">
                <IconUsersOutlineRegular size={14} aria-hidden="true" />
                <span className="omx-reply-picker-option-name">{t('replyPickerAll')}</span>
                <span className="omx-bot-caption">{t('replyPickerAllHint')}</span>
              </span>
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            staticScale
            role="option"
            aria-selected={audience.kind === 'all'}
            className="omx-reply-picker-option"
            onClick={() => pick('')}
          >
            <span className="omx-reply-picker-option-inner">
              <IconUsersOutlineRegular size={14} aria-hidden="true" />
              <span className="omx-reply-picker-option-name">{t('replyPickerAll')}</span>
              <span className="omx-bot-caption">{t('replyPickerAllHint')}</span>
            </span>
          </Button>
        )}
        {members.filter(m => m?.name).map(member => {
          const selected = audience.kind === 'members' && audience.targets.some(tItem => tItem.id === member.id)
          return <Button
            key={member.id}
            size="sm"
            variant="ghost"
            staticScale
            role="option"
            aria-selected={selected}
            className="omx-reply-picker-option"
            onClick={() => pick(member.name)}
          >
            <span className="omx-reply-picker-option-inner">
              <BotAvatar bot={member} size={16} />
              <span className="omx-reply-picker-option-name">{`@${member.name}`}</span>
              {member.role && <span className="omx-bot-caption">{member.role}</span>}
            </span>
          </Button>
        })}
      </div>,
      document.body,
    )}
  </>
}

function useResolvedSnapshot(useBots, botsClient) {
  const subscribed = useSyncExternalStore(
    botsClient?.subscribe ?? EMPTY_SUB,
    botsClient?.getSnapshot ?? (() => undefined),
  )
  return typeof useBots === 'function' ? useBots(s => s) : subscribed
}

/**
 * DSH slot adapter for conversation.input.left (order 18) inside group rooms.
 * Also registers the per-session reply bridge so transcript "Reply" actions
 * can populate the active composer draft.
 */
export function GroupComposerReplyPicker({
  t,
  sessionId,
  useInput,
  inputActions,
  hooks,
  botsClient: botsClientProp,
  useBots,
}) {
  const botsClient = botsClientProp ?? hooks?.bots
  const snapshot = useResolvedSnapshot(useBots, botsClient)
  const input = typeof useInput === 'function' ? useInput(s => s) : null
  const room = roomForComposerSession(snapshot, sessionId)
  const readOnly = snapshot?.readOnly === true
  const draft = typeof input?.draft === 'string' ? input.draft : ''
  const draftRef = useRef(draft)
  draftRef.current = draft

  const botById = useMemo(() => new Map((snapshot?.bots ?? []).map(b => [b.id, b])), [snapshot?.bots])
  const members = useMemo(
    () => (room?.members ?? []).map(id => botById.get(id)).filter(Boolean),
    [room?.members, botById],
  )
  const membersRef = useRef(members)
  membersRef.current = members
  const allLabel = t('mentionAllName')

  const rootRef = useRef(null)
  const applyTargetRef = useRef(null)
  applyTargetRef.current = targetName => {
    if (readOnly) return false
    let applied = false
    if (typeof inputActions?.setDraft === 'function') {
      const nextDraft = applyLeadingReplyTarget(draftRef.current, targetName, membersRef.current, allLabel)
      inputActions.setDraft(nextDraft)
      applied = true
    } else if (typeof inputActions?.insertText === 'function' && targetName) {
      const span = typeof inputActions?.captureInsertion === 'function'
        ? inputActions.captureInsertion()
        : null
      if (!span) return false
      applied = Boolean(inputActions.insertText(`@${targetName} `, span))
    }
    if (!applied) return false
    queueMicrotask(() => {
      const scopedCard = rootRef.current?.closest?.('[data-composer-card]')
      const editable = scopedCard?.querySelector?.('[contenteditable="true"]')
        ?? (typeof document !== 'undefined'
          ? document.querySelector('[data-composer-card] [contenteditable="true"]')
          : null)
      editable?.focus?.({ preventScroll: true })
    })
    return true
  }

  useEffect(() => {
    if (!room || !sessionId) return undefined
    return registerRoomReplyHandler(sessionId, targetName => applyTargetRef.current?.(targetName) ?? false)
  }, [room?.id, sessionId])

  if (!room) return null
  return <span ref={rootRef} className="omx-reply-picker-slot">
    <GroupReplyPicker
      key={room.id}
      value={draft}
      members={members}
      replyMode={room.mode ?? 'everyone'}
      adminId={room.admin}
      readOnly={readOnly}
      t={t}
      onSelectTarget={targetName => { applyTargetRef.current?.(targetName) }}
    />
  </span>
}
