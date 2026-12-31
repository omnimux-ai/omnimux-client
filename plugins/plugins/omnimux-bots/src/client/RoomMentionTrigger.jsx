import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from 'dsh-ui-kit/button'
import { IconStopFillRegular, IconUsersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { BotAvatar } from './avatar-art.jsx'
import { containsNode } from './a11y-helpers.js'
import { activeSpeakersForRoom, roomForComposerSession } from './store.js'

export const ROOM_MEMBER_TRIGGER_NAME = 'omnimux-bots-members'

const EMPTY_SUB = () => () => {}
const leadingSpaceBySession = new Map()
const replyHandlersBySession = new Map()

export function registerRoomReplyHandler(sessionId, handler) {
  if (typeof sessionId !== 'string' || !sessionId || typeof handler !== 'function') return () => {}
  replyHandlersBySession.set(sessionId, handler)
  return () => {
    if (replyHandlersBySession.get(sessionId) === handler) {
      replyHandlersBySession.delete(sessionId)
    }
  }
}

export function triggerRoomReply(sessionId, targetName) {
  if (typeof sessionId !== 'string' || !sessionId) return false
  const handler = replyHandlersBySession.get(sessionId)
  if (typeof handler !== 'function') return false
  return Boolean(handler(targetName))
}

export function markRoomMentionLeadingSpace(sessionId, needed) {
  if (typeof sessionId !== 'string' || !sessionId) return
  if (needed) leadingSpaceBySession.set(sessionId, true)
  else leadingSpaceBySession.delete(sessionId)
}

function consumeLeadingSpace(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return false
  const val = leadingSpaceBySession.get(sessionId) === true
  leadingSpaceBySession.delete(sessionId)
  return val
}

function useResolvedSnapshot(useBots, botsClient) {
  const subscribed = useSyncExternalStore(
    botsClient?.subscribe ?? EMPTY_SUB,
    botsClient?.getSnapshot ?? (() => undefined),
  )
  return typeof useBots === 'function' ? useBots(s => s) : subscribed
}

function RoomEveryoneIcon({ size = 14 }) {
  return <IconUsersOutlineRegular size={size} aria-hidden="true" />
}

function getMemberIcon(iconCache, bot) {
  const avatarKey = bot?.avatar ? JSON.stringify(bot.avatar) : ''
  const key = `${bot.id}:${bot.color || ''}:${avatarKey}`
  let IconComp = iconCache.get(key)
  if (!IconComp) {
    const memberSnapshot = bot
    IconComp = function RoomMemberAvatarIcon({ size = 14 }) {
      return <BotAvatar bot={memberSnapshot} size={size} />
    }
    iconCache.set(key, IconComp)
  }
  return IconComp
}

function resolveRoomAndMembers(client, sessionId) {
  const snap = client?.getSnapshot?.()
  const room = roomForComposerSession(snap, sessionId)
  if (!room) return undefined
  const botsById = new Map((snap?.bots ?? []).map(b => [b.id, b]))
  const members = (room.members ?? []).map(id => botsById.get(id)).filter(Boolean)
  return { snap, room, members }
}

export function createRoomMemberTriggerSource({ client, t }) {
  const iconCache = new Map()
  return {
    trigger: '@',
    name: ROOM_MEMBER_TRIGGER_NAME,
    order: -20,
    showGroupTitle: false,
    async candidates(session, { query = '' } = {}) {
      const info = resolveRoomAndMembers(client, session?.sessionId)
      if (!info) return []
      const section = t ? t('mentionPickerLabel') : 'Mention member'
      const allName = t ? t('mentionAllName') : 'everyone'
      const allRole = t ? t('mentionAllRole') : 'All members'
      const q = String(query ?? '').trim().toLowerCase()
      const items = []
      const matchesAll = !q
        || allName.toLowerCase().includes(q)
        || allRole.toLowerCase().includes(q)
        || 'everyone'.includes(q)
        || 'all'.includes(q)
      if (matchesAll) {
        items.push({
          name: allName,
          description: allRole,
          icon: RoomEveryoneIcon,
          section,
          value: allName,
        })
      }
      for (const member of info.members) {
        if (!member?.name) continue
        const nameMatch = member.name.toLowerCase().includes(q)
        const roleMatch = String(member.role ?? '').toLowerCase().includes(q)
        if (q && !nameMatch && !roleMatch) continue
        items.push({
          name: member.name,
          ...(member.role ? { description: member.role } : {}),
          icon: getMemberIcon(iconCache, member),
          section,
          value: member.name,
        })
      }
      return items
    },
    onPick({ candidate, session, span }) {
      const target = String(candidate?.value ?? candidate?.name ?? '').trim()
      if (!target) return undefined
      const hadFlag = consumeLeadingSpace(session?.sessionId)
      const prependSpace = Boolean(span && span.start === span.end && hadFlag)
      return { text: `${prependSpace ? ' ' : ''}@${target} ` }
    },
    lexicon(session) {
      const info = resolveRoomAndMembers(client, session?.sessionId)
      if (!info) return undefined
      const names = new Set()
      for (const member of info.members) {
        const clean = String(member?.name ?? '').trim()
        if (clean && !/\s/.test(clean)) names.add(clean)
      }
      const allName = t ? t('mentionAllName') : ''
      for (const token of [allName, 'everyone', 'all']) {
        const clean = String(token ?? '').trim()
        if (clean && !/\s/.test(clean)) names.add(clean)
      }
      return [...names]
    },
    subscribeLexicon(session, listener) {
      if (!client || typeof client.subscribe !== 'function') return () => {}
      const sid = session?.sessionId
      const initial = resolveRoomAndMembers(client, sid)
      if (!initial && !String(sid ?? '').startsWith('bot-room-relay-')) return () => {}
      let prevKey = initial ? initial.members.map(m => `${m.id}:${m.name ?? ''}`).join('\0') : ''
      return client.subscribe(() => {
        const next = resolveRoomAndMembers(client, sid)
        const nextKey = next ? next.members.map(m => `${m.id}:${m.name ?? ''}`).join('\0') : ''
        if (nextKey !== prevKey) {
          prevKey = nextKey
          listener()
        }
      })
    },
  }
}

function findPrecedingLeafChar(startContainer, startOffset, lineScope) {
  if (startContainer.nodeType === 3 && startOffset > 0) {
    return startContainer.textContent.charAt(startOffset - 1)
  }
  let cur = startContainer
  if (startContainer.nodeType === 1 && startOffset > 0) {
    const prevChild = startContainer.childNodes?.[startOffset - 1]
    if (prevChild) {
      if (prevChild.nodeType === 3) return prevChild.textContent.slice(-1)
      if (prevChild.nodeName === 'BR') return ''
      if (prevChild.getAttribute?.('contenteditable') === 'false' || prevChild.dataset?.lexicalDecorator === 'true') {
        return '\uFFFC'
      }
      return prevChild.textContent?.slice(-1) ?? ''
    }
  }
  while (cur && cur !== lineScope) {
    let sib = cur.previousSibling
    while (sib) {
      if (sib.nodeType === 3) {
        if (sib.textContent.length > 0) return sib.textContent.slice(-1)
      } else if (sib.nodeType === 1) {
        if (sib.nodeName === 'BR') return ''
        if (sib.getAttribute?.('contenteditable') === 'false' || sib.dataset?.lexicalDecorator === 'true') {
          return '\uFFFC'
        }
        const text = sib.textContent ?? ''
        if (text.length > 0) return text.slice(-1)
      }
      sib = sib.previousSibling
    }
    cur = cur.parentNode
  }
  return ''
}

function inspectEditableBeforeCaret(editable) {
  const doc = editable?.ownerDocument
  const sel = doc?.defaultView?.getSelection?.() ?? (typeof window !== 'undefined' ? window.getSelection?.() : null)
  if (!doc || !sel || sel.rangeCount === 0) return null
  const range = sel.getRangeAt(0)
  if (!range?.startContainer || !containsNode(editable, range.startContainer)) return null

  const { startContainer, startOffset } = range
  const block = startContainer.nodeType === 1
    ? startContainer.closest?.('p, div, li')
    : startContainer.parentElement?.closest?.('p, div, li')
  const lineScope = block && containsNode(editable, block) ? block : editable
  const charBefore = findPrecedingLeafChar(startContainer, startOffset, lineScope)

  let lineText = ''
  if (typeof doc.createRange === 'function') {
    const lineRange = doc.createRange()
    lineRange.selectNodeContents(lineScope)
    lineRange.setEnd(startContainer, startOffset)
    lineText = lineRange.toString()
  }
  return { charBefore, lineText }
}

export function GroupMentionButton({
  t,
  sessionId,
  useInput,
  inputActions,
  hooks,
  botsClient: botsClientProp,
  useBots,
  toggleRoomMemberMenu,
}) {
  const botsClient = botsClientProp ?? hooks?.bots
  const snapshot = useResolvedSnapshot(useBots, botsClient)
  const input = typeof useInput === 'function' ? useInput(s => s) : null
  const room = roomForComposerSession(snapshot, sessionId)
  if (!room) return null

  const readOnly = snapshot?.readOnly === true
  const draft = typeof input?.draft === 'string' ? input.draft : ''
  const draftRev = typeof input?.draftRev === 'number' ? input.draftRev : 0

  const handleClick = (event) => {
    if (readOnly || typeof toggleRoomMemberMenu !== 'function') return
    const card = event?.currentTarget?.closest?.('[data-composer-card]')
    const editable = card?.querySelector?.('[contenteditable="true"]') ?? null

    const captured = typeof inputActions?.captureInsertion === 'function'
      ? inputActions.captureInsertion()
      : null
    const preFocusDomCaret = inspectEditableBeforeCaret(editable)
    if (editable && typeof document !== 'undefined' && document.activeElement !== editable && typeof editable.focus === 'function') {
      editable.focus({ preventScroll: true })
    }
    const domCaret = preFocusDomCaret ?? inspectEditableBeforeCaret(editable)
    const rawStart = typeof captured?.start === 'number' ? captured.start : draft.length
    const rawEnd = typeof captured?.end === 'number' ? captured.end : rawStart
    const rev = typeof captured?.draftRev === 'number' ? captured.draftRev : draftRev
    const start = Math.max(0, rawStart)
    const end = Math.max(start, rawEnd)
    const isCollapsed = start === end

    let charBefore = ''
    let linePrefix = ''
    if (domCaret) {
      charBefore = domCaret.charBefore
      linePrefix = domCaret.lineText
    } else if (!captured || start <= draft.length) {
      const idx = Math.min(start, draft.length)
      charBefore = idx > 0 ? draft[idx - 1] : ''
      linePrefix = draft.slice(0, idx)
    }

    const replaceExistingAt = isCollapsed && start > 0 && charBefore === '@'
    const spanStart = replaceExistingAt ? start - 1 : start
    const needsSpace = start > 0 && !replaceExistingAt && charBefore !== '' && !/\s/.test(charBefore)
    const effectiveLine = replaceExistingAt ? linePrefix.slice(0, -1) : linePrefix
    const position = spanStart === 0 || effectiveLine.trim() === '' ? 'leading' : 'inline'
    markRoomMentionLeadingSpace(sessionId, needsSpace)
    toggleRoomMemberMenu(sessionId, { start: spanStart, end, draftRev: rev, position })
  }

  return (
    <Button
      size="xs"
      variant="ghost"
      className="omx-room-mention-trigger"
      data-omx-room-mention="true"
      disabled={readOnly}
      aria-label={t('mentionPickerLabel')}
      onMouseDown={event => event.preventDefault()}
      onClick={handleClick}
    >
      {t('mentionButton')}
    </Button>
  )
}

export function GroupStopButton({
  t,
  sessionId,
  hooks,
  botsClient: botsClientProp,
  useBots,
}) {
  const botsClient = botsClientProp ?? hooks?.bots
  const snapshot = useResolvedSnapshot(useBots, botsClient)
  const [stopping, setStopping] = useState(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const room = roomForComposerSession(snapshot, sessionId)
  const activeSpeakers = room ? activeSpeakersForRoom(snapshot, room.id) : []
  if (!room || activeSpeakers.length === 0) return null

  const readOnly = snapshot?.readOnly === true
  const handleStop = async () => {
    if (readOnly || stopping || typeof botsClient?.stopGroup !== 'function') return
    setStopping(true)
    try {
      await botsClient.stopGroup(room.id, {})
    } catch {
      // Stop errors surface through the room transcript or alerts.
    } finally {
      if (mountedRef.current) setStopping(false)
    }
  }

  return (
    <Button
      size="xs"
      variant="danger"
      className="omx-room-stop-btn"
      data-omx-room-stop="true"
      leadingIcon={<IconStopFillRegular size={11} />}
      disabled={readOnly || stopping}
      loading={stopping}
      aria-label={t('stopAll')}
      onMouseDown={event => event.preventDefault()}
      onClick={() => void handleStop()}
    >
      {t('stopAll')}
    </Button>
  )
}
