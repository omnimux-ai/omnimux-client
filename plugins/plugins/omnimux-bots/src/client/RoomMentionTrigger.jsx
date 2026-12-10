import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from 'dsh-ui-kit'
import { IconStopFillRegular, IconUsersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { BotAvatar } from './avatar-art.jsx'
import { activeSpeakersForRoom, roomForComposerSession } from './store.js'

export const ROOM_MEMBER_TRIGGER_NAME = 'omnimux-bots-members'

const EMPTY_SUB = () => () => {}
const leadingSpaceBySession = new Map()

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

export function GroupMentionButton({
  t,
  sessionId,
  useInput,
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
  const rawCaret = typeof input?.caret === 'number'
    ? input.caret
    : (typeof input?.selection?.end === 'number' ? input.selection.end : draft.length)
  const caret = Math.max(0, Math.min(draft.length, rawCaret))

  const handleClick = () => {
    if (readOnly || typeof toggleRoomMemberMenu !== 'function') return
    const charBefore = caret > 0 ? draft[caret - 1] : ''
    const replaceExistingAt = charBefore === '@'
    const spanStart = replaceExistingAt ? caret - 1 : caret
    const needsSpace = !replaceExistingAt && caret > 0 && !/\s/.test(charBefore)
    const position = draft.slice(0, spanStart).trim() === '' ? 'leading' : 'inline'
    markRoomMentionLeadingSpace(sessionId, needsSpace)
    toggleRoomMemberMenu(sessionId, { start: spanStart, end: caret, draftRev, position })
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
