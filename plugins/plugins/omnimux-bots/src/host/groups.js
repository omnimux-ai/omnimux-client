import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { registerBotTool } from './tool-admission.js'
import { MAX_EXTRA_DIRS } from '../protocol.js'
import { parseReplies } from '../vendor/group-replies.js'
import { mentionSpans } from '../vendor/mentions.js'
import {
  addressedMembers,
  classifyBotGroupSpeech,
  resolveUserInvite,
  roomCall,
  roomVisible,
  waitsOnMember,
} from '../vendor/room-message.js'
import { roomMemberAddress } from '../vendor/threads.js'
import { BOTS_SOURCE_KIND, deliverPrompt, headOf, textOf, wakeSingleQueuedInput } from './delivery.js'
import { checkDirectoryOverlap, cleanExtraDirs, cleanWorkDir } from './folders.js'
import { searchGroupBook } from './group-search.js'
import { canonicalDir, sessionQueue } from './scheduler.js'
import { cancelNativeSession, provisionSession, observe, waitForSignal } from './sessions.js'
import { BotError } from './state.js'
import { ROOM_LOG_CACHE_MAX } from './ledger.js'
import { createRoomJobTracker } from './room-jobs.js'
import { isExplicitRoomStop, recoverInvitation, roomTurnEvidence } from './room-recovery.js'
import { digest, invitationId, postReceipt, registerInvitations, roomPostKey } from './room-posts.js'

export const MIN_GROUP_MEMBERS = 2
export const MAX_GROUP_MEMBERS = 12
export const MAX_NOTICE_CHARS = 2000
export const MAX_ROOM_NAME_CHARS = 80
export { ROOM_LOG_CACHE_MAX }
export const ROOM_WORK_GRACE_MS = 15_000
const MAX_ROOM_FILES = 24
const DEFAULT_READ_LIMIT = 40
const MAX_READ_LIMIT = 200
const PERMISSION_SET = new Set(['default', 'full', 'plan', 'review'])
const TERMINAL_STATUSES = new Set(['done', 'failed', 'stopped'])

export const groupBook = roomId => `group-${roomId}`
// Replayed input can acquire a new context without generating a new group row.
// Keep these IDs out of history, sequence numbers and invitation recovery.
const relayContextBook = roomId => `relay-context-${roomId}`

function trimString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function parseMentions(text, bots = []) {
  const spans = mentionSpans(text, bots ?? [])
  const seen = new Set()
  const found = []
  let all = false
  for (const span of spans) {
    if (span.all) {
      all = true
    } else if (span.bot && !seen.has(span.bot.id)) {
      seen.add(span.bot.id)
      found.push(span.bot)
    }
  }
  return { all, found, spans }
}

function assertWritable(isReadOnly) {
  if (isReadOnly?.() === true) {
    throw new BotError('readonly', 'Bot storage is read-only.')
  }
}

function parseBotText(text) {
  const raw = typeof text === 'string' ? text : ''
  const trimmed = raw.trim()
  if (!trimmed) return { text: '', passed: true }
  if (trimmed === '[PASS]' || trimmed === 'PASS') return { text: '', passed: true }
  const { replies } = parseReplies(trimmed)
  if (Array.isArray(replies) && replies.length > 0) {
    const joined = replies
      .map(r => (typeof r?.text === 'string' ? r.text.trim() : ''))
      .filter(Boolean)
      .join('\n')
    if (joined) return { text: joined, passed: false }
  }
  return { text: trimmed, passed: false }
}

function isUnsupportedMediaError(errOrMsg) {
  const code = typeof errOrMsg === 'string' ? errOrMsg : (errOrMsg?.code ?? errOrMsg?.details?.reason ?? '')
  const msg = typeof errOrMsg === 'string' ? errOrMsg : (errOrMsg?.message ?? '')
  return code === 'session/attachment-invalid'
    || code === 'MODEL_DOES_NOT_SUPPORT_IMAGES'
    || code === 'UNSUPPORTED_CONTENT'
    || /MODEL_DOES_NOT_SUPPORT_IMAGES|UNSUPPORTED_CONTENT|does not support image|requires a vision model/i.test(String(msg))
}

function errorTextOf(err, fallback = 'Turn failed') {
  if (typeof err === 'string') return err || fallback
  if (err && typeof err === 'object') {
    if (typeof err.message === 'string' && err.message) return err.message
    if (typeof err.code === 'string' && err.code) return err.code
  }
  return err ? String(err) : fallback
}

function normalizeRoomFiles(rawFiles) {
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) return []
  const out = []
  for (const item of rawFiles.slice(0, MAX_ROOM_FILES)) {
    if (!item || typeof item !== 'object') continue
    const kind = item.kind === 'image' || item.type === 'image' ? 'image' : 'file'
    const rawName = trimString(item.name ?? item.attachment?.name ?? item.label ?? '')
    const name = rawName ? rawName.slice(0, 180) : (kind === 'image' ? 'image' : 'attachment')
    const mimeType = trimString(item.mimeType ?? item.mediaType ?? item.attachment?.mediaType ?? item.attachment?.mimeType ?? '').slice(0, 120)
    const sizeRaw = item.size ?? item.attachment?.size
    const size = Number.isFinite(sizeRaw) && sizeRaw >= 0 ? Math.trunc(sizeRaw) : undefined
    const attachmentId = trimString(item.attachmentId ?? item.attachment?.id ?? item.attachment?.attachmentId ?? '').slice(0, 180)
    const source = trimString(item.source ?? '').slice(0, 40)
    out.push({
      kind,
      name,
      ...(mimeType ? { mimeType } : {}),
      ...(size !== undefined ? { size } : {}),
      ...(attachmentId ? { attachmentId } : {}),
      ...(source ? { source } : {}),
    })
  }
  return out
}

export function pickRoom(ref, stateObj) {
  const rooms = Object.values(stateObj?.rooms ?? {})
  if (rooms.length === 0) return undefined
  const trimmed = trimString(ref)
  if (!trimmed) return undefined
  if (stateObj?.rooms?.[trimmed]) return stateObj.rooms[trimmed]
  const exact = rooms.find(room => room.name === trimmed)
  if (exact) return exact
  const folded = trimmed.toLowerCase()
  return rooms.find(room => trimString(room.name).toLowerCase() === folded)
}

export function createGroupsService(ctx, {
  getState,
  commitState,
  withStateLock,
  botOf,
  ownerOf,
  isMain,
  roster,
  privacy,
  scheduler,
  approvals,
  extraFolders,
  runtimeConfig,
  ledger,
  getTeamDir,
  getDataRoots,
  getGroupTasks,
  getGroupGoals,
  getRoomReports,
  emitRoomEvent = () => {},
  onStateChanged = () => {},
  onRoomRowsChanged = () => {},
  onGroupDeleted,
  graceMs = ROOM_WORK_GRACE_MS,
  recoveryTimeoutMs = 3_000,
  jobNoticeMs = 15_000,
  jobTimeoutMs = 600_000,
  warn = () => {},
} = {}) {
  const activeSpeakers = new Map() // `${roomId}:${botId}` -> state
  const roomQueues = new Map() // roomId -> Promise
  const memberReads = new Map() // Member key -> pending reads, including concurrent calls.
  const memberStops = new Map() // roomId or roomId:botId -> current stop record
  const roomSessionInflight = new Map() // roomId -> Promise
  const sessionWaiters = new Map() // sessionId -> { roomId, botId, workId, callId, chunks, settle }
  const wakingParents = new Set()
  let localLock = Promise.resolve()
  let disposed = false
  let adopting = true
  let startupDeadline
  // An adopted turn can finish while other rooms are still being restored.
  // Its event-driven checks share slots with the initial reads.
  const roomProbes = sessionQueue(3)
  const startupWakes = new Set()

  const runLocked = typeof withStateLock === 'function'
    ? withStateLock
    : (fn) => {
        const next = localLock.then(() => fn())
        localLock = next.then(() => undefined, () => undefined)
        return next
      }

  const groupTasks = () => getGroupTasks?.()
  const groupGoals = () => getGroupGoals?.()
  const roomReports = () => getRoomReports?.()
  const findRoom = (stateObj, roomId) => stateObj?.rooms?.[roomId]
  const coordDb = () => scheduler?.coordDb
  const hasCoordDb = () => {
    const db = coordDb()
    return db != null && !db.isClosed?.()
  }
  const writableCoordDb = () => hasCoordDb() && coordDb().readonly !== true && scheduler?.isReadOnly?.() !== true

  async function mutateState(fn, { sessionId } = {}) {
    return runLocked(async () => {
      const current = getState()
      const draft = structuredClone(current)
      if (!draft.rooms || typeof draft.rooms !== 'object') draft.rooms = {}
      const result = await fn(draft)
      if (result?.__skipSave) return result.value
      await commitState(draft, sessionId ? { sessionId } : undefined)
      return result
    })
  }

  async function mutateRoom(roomId, fn, opts) {
    return mutateState(async (draft) => {
      const target = draft.rooms?.[roomId]
      if (!target) return { __skipSave: true, value: undefined }
      return fn(target, draft)
    }, opts)
  }

  function isSpeakingInRoom(botId, roomId) {
    if (!botId || !roomId) return false
    return activeSpeakers.has(`${roomId}:${botId}`)
  }

  function memberStopGuard(roomId, botId) {
    const key = `${roomId}:${botId}`
    const roomStop = memberStops.get(roomId)
    const memberStop = memberStops.get(key)
    const available = !roomStop?.pending && !memberStop?.pending
    return () => available && !disposed && memberStops.get(roomId) === roomStop && memberStops.get(key) === memberStop
  }

  function watchMemberRead(key, cancel) {
    const pending = memberReads.get(key) ?? new Set()
    memberReads.set(key, pending)
    pending.add(cancel)
    return () => {
      pending.delete(cancel)
      if (!pending.size) memberReads.delete(key)
    }
  }

  // Bound native waits even for an observer that ignores cancellation. Only
  // evidence reads may retry, once during startup, never an inbox mutation.
  async function awaitRecovery(key, run, retryRead = false) {
    const attempts = retryRead && startupDeadline ? 2 : 1
    for (let i = 0; i < attempts && !disposed; i++) {
      const remaining = startupDeadline ? startupDeadline - performance.now() : recoveryTimeoutMs
      if (remaining <= 0) return
      const controller = new AbortController()
      const release = watchMemberRead(key, () => controller.abort())
      const expired = new DOMException('Group recovery timed out.', 'TimeoutError')
      const timer = setTimeout(() => controller.abort(expired), Math.min(remaining, recoveryTimeoutMs))
      try {
        return await waitForSignal(controller.signal, () => run(controller.signal))
      } catch (error) {
        if (!controller.signal.aborted) throw error
        if (controller.signal.reason !== expired) return
      } finally {
        clearTimeout(timer)
        release()
      }
    }
  }

  function readTurn(key, sessionId, deliveryKey, isCurrent, jobLimits) {
    return awaitRecovery(key, signal => roomTurnEvidence(ctx, sessionId, deliveryKey,
      () => !signal.aborted && isCurrent(), signal, jobLimits), true)
  }

  async function withStoppingMembers(roomId, botIds, stop, { all = false } = {}) {
    const keys = [...new Set(botIds)].map(botId => `${roomId}:${botId}`)
    if (all) keys.push(roomId) // Members may join during an outstanding cancellation.
    for (const key of keys) {
      const previous = memberStops.get(key)
      // Replace the record to invalidate work that started before this stop.
      memberStops.set(key, { pending: (previous?.pending ?? 0) + 1 })
      // An active recovery can await more evidence even after its waiter was
      // stopped. Leave session provisioning serialized for the next turn.
      for (const cancel of memberReads.get(key) ?? []) cancel()
      if (activeSpeakers.has(key)) roomQueues.delete('turn:' + key)
    }
    try {
      return await stop()
    } finally {
      for (const key of keys) memberStops.get(key).pending -= 1
    }
  }

  function isMemberStopping(roomId, botId) {
    return Boolean(memberStops.get(roomId)?.pending || memberStops.get(`${roomId}:${botId}`)?.pending)
  }

  function discardStoppedMemberInput(roomId, botId, sessionId) {
    const agent = ctx.agents?.get?.(sessionId)
    if (agent?.session?.header?.id !== sessionId || !hasCoordDb()) return
    const db = coordDb()
    // A cold Session can still hold an input from before the stop. Remove only
    // this member's definitively stopped work before an enqueue wakes the driver.
    for (const message of [...(agent.inbox?.nextStep ?? []), ...(agent.inbox?.nextTurn ?? [])]) {
      const source = message.source
      if (source?.kind !== BOTS_SOURCE_KIND || source.roomId !== roomId || source.botId !== botId || !source.coordWorkId) continue
      const work = db.getWork(source.coordWorkId)
      if (work?.status !== 'stopped' || work.kind !== 'room_work' || work.originKind !== 'group' ||
          work.roomId !== roomId || work.botId !== botId || work.sessionId !== sessionId) continue
      if (!agent.inbox.remove?.(message.id)) {
        throw new BotError('unknown-delivery', 'A stopped group message is still in the native inbox.')
      }
    }
  }

  function listActiveRoomSpeakers(roomId) {
    const out = []
    for (const [key, entry] of activeSpeakers) {
      if (key.startsWith(`${roomId}:`)) {
        out.push({ botId: entry.botId, workId: entry.workId, callId: entry.callId, startedAt: entry.startedAt })
      }
    }
    return out
  }

  function resolveMemberBot(stateObj, ref) {
    const trimmed = trimString(ref)
    if (!trimmed) return undefined
    if (stateObj?.bots?.[trimmed]) return stateObj.bots[trimmed]
    return Object.values(stateObj?.bots ?? {}).find(b => b.name === trimmed || trimString(b.name).toLowerCase() === trimmed.toLowerCase())
  }

  function validateRoomName(name, stateObj, ignoreRoomId) {
    const trimmed = trimString(name)
    if (!trimmed) throw new BotError('invalid', 'Group name is required.')
    if (trimmed.length > MAX_ROOM_NAME_CHARS) {
      throw new BotError('invalid', `Group name must be at most ${MAX_ROOM_NAME_CHARS} characters.`)
    }
    const lower = trimmed.toLowerCase()
    for (const room of Object.values(stateObj?.rooms ?? {})) {
      if (room.id === ignoreRoomId) continue
      if (trimString(room.name).toLowerCase() === lower) {
        throw new BotError('conflict', `Group "${trimmed}" already exists.`)
      }
    }
    return trimmed
  }

  function autoRoomName(memberIds, stateObj) {
    const base = memberIds
      .map(id => stateObj?.bots?.[id]?.name)
      .filter(Boolean)
      .slice(0, 3)
      .join(', ')
      .slice(0, MAX_ROOM_NAME_CHARS) || 'Group'
    const taken = new Set(Object.values(stateObj?.rooms ?? {}).map(r => trimString(r.name).toLowerCase()))
    if (!taken.has(base.toLowerCase())) return base
    for (let n = 2; n < 1000; n += 1) {
      const candidate = `${base} ${n}`.slice(0, MAX_ROOM_NAME_CHARS)
      if (!taken.has(candidate.toLowerCase())) return candidate
    }
    return `${base} ${randomUUID().slice(0, 4)}`.slice(0, MAX_ROOM_NAME_CHARS)
  }

  function validateMembers(memberRefs, stateObj) {
    if (!Array.isArray(memberRefs)) {
      throw new BotError('invalid', 'Group members must be an array of Bot ids or names.')
    }
    const ids = []
    const seen = new Set()
    for (const ref of memberRefs) {
      const bot = resolveMemberBot(stateObj, ref)
      if (!bot) {
        throw new BotError('not-found', `Bot "${String(ref ?? '')}" was not found.`)
      }
      if (bot.private) {
        throw new BotError('forbidden', `Private Bot "${bot.name}" cannot join a group chat.`)
      }
      if (!seen.has(bot.id)) {
        seen.add(bot.id)
        ids.push(bot.id)
      }
    }
    if (ids.length < MIN_GROUP_MEMBERS || ids.length > MAX_GROUP_MEMBERS) {
      throw new BotError('invalid', `Group must have between ${MIN_GROUP_MEMBERS} and ${MAX_GROUP_MEMBERS} members (got ${ids.length}).`)
    }
    privacy?.checkNoPrivate?.(ids)
    return ids
  }

  function validateReplyMode(mode) {
    const normalized = trimString(mode || 'admin')
    if (normalized !== 'admin' && normalized !== 'everyone') {
      throw new BotError('invalid', `reply_mode must be "admin" or "everyone" (got "${mode}").`)
    }
    return normalized
  }

  function validatePermission(permission, { actor } = {}) {
    if (permission !== undefined && actor !== undefined && actor !== 'user') {
      throw new BotError('forbidden', 'Only the user can change Bot permission settings.')
    }
    if (permission === undefined || permission === null || permission === '' || trimString(permission) === 'default') {
      return 'default'
    }
    const clean = trimString(permission)
    if (typeof runtimeConfig?.validatePermissionPreset === 'function' && ctx.get?.('permissionPresets')) {
      return runtimeConfig.validatePermissionPreset(clean, { actor }) ?? 'default'
    }
    if (!PERMISSION_SET.has(clean)) {
      throw new BotError('invalid', `permission must be one of ${[...PERMISSION_SET].join(', ')}.`)
    }
    return clean
  }

  function validateNotice(notice) {
    if (notice === undefined || notice === null) return ''
    if (typeof notice !== 'string') throw new BotError('invalid', 'notice must be a string.')
    const trimmed = notice.trim()
    if (trimmed.length > MAX_NOTICE_CHARS) {
      throw new BotError('invalid', `Group notice must be at most ${MAX_NOTICE_CHARS} characters.`)
    }
    return trimmed
  }

  async function resolveRoomWorkDirs(workDirInput, extraDirsInput, stateObj = getState()) {
    const dirOpts = { teamDir: getTeamDir?.(), dataRoots: getDataRoots?.() }
    const workDir = await cleanWorkDir(workDirInput, dirOpts)
    const extraDirs = await cleanExtraDirs(extraDirsInput, dirOpts)
    if (extraDirs.length > MAX_EXTRA_DIRS) {
      throw new BotError('invalid', `Group can attach at most ${MAX_EXTRA_DIRS} extra directories.`)
    }
    const resolveWorkspacePath = id => ctx.workspaceRegistry?.get?.(id)?.path
    if (workDir) {
      await checkDirectoryOverlap({
        dir: workDir,
        isPrivate: false,
        teamDir: getTeamDir?.(),
        bots: stateObj?.bots ?? {},
        rooms: stateObj?.rooms ?? {},
        privateArchives: stateObj?.privateArchives ?? [],
        resolveWorkspacePath,
      })
    }
    for (const dir of extraDirs) {
      await checkDirectoryOverlap({
        dir,
        isPrivate: false,
        teamDir: getTeamDir?.(),
        bots: stateObj?.bots ?? {},
        rooms: stateObj?.rooms ?? {},
        privateArchives: stateObj?.privateArchives ?? [],
        resolveWorkspacePath,
      })
    }
    return { workDir, extraDirs }
  }

  function effectiveRootsForMember(room, bot) {
    const seen = new Set()
    const out = []
    for (const dir of [room?.workDir, ...(room?.extraDirs ?? []), ...(bot?.extraDirs ?? [])]) {
      const clean = canonicalDir(dir)
      if (!clean || seen.has(clean)) continue
      seen.add(clean)
      out.push(dir)
    }
    return out
  }

  function effectiveRoomRoots(room) {
    const seen = new Set()
    const out = []
    for (const dir of [room?.workDir, ...(room?.extraDirs ?? [])]) {
      const clean = canonicalDir(dir)
      if (!clean || seen.has(clean)) continue
      seen.add(clean)
      out.push(dir)
    }
    return out
  }

  function resolveRoomTargetLocation(room, stateObj = getState()) {
    if (room?.workDir) return { cwd: room.workDir }
    const memberBots = (room?.members ?? []).map(id => stateObj?.bots?.[id]).filter(Boolean)
    const adminBot = room?.admin ? stateObj?.bots?.[room.admin] : undefined
    const mainBots = (stateObj?.mainBotIds ?? []).map(id => stateObj?.bots?.[id]).filter(Boolean)
    const ordered = [...(adminBot ? [adminBot] : []), ...memberBots, ...mainBots]
    for (const b of ordered) {
      if (!b || b.private === true) continue
      if (b.workDir) return { cwd: b.workDir }
      if (b.workspaceId) return { workspaceId: b.workspaceId }
    }
    const teamDir = getTeamDir?.()
    if (teamDir) return { cwd: teamDir }
    return {}
  }

  function roomBySessionId(sessionId) {
    const clean = trimString(sessionId)
    if (!clean) return undefined
    for (const room of Object.values(getState()?.rooms ?? {})) {
      if (room?.sessionId === clean) return room
    }
    return undefined
  }

  function roomSessionForMemberSession(memberSessionId) {
    const clean = trimString(memberSessionId)
    if (!clean) return undefined
    for (const room of Object.values(getState()?.rooms ?? {})) {
      if (!room?.sessionId) continue
      const sessionsMap = room.sessions ?? {}
      if (Object.values(sessionsMap).includes(clean)) return room.sessionId
    }
    return undefined
  }

  async function reconcileLedger(room, postingKey) {
    if (!ledger) return
    const book = groupBook(room.id)
    const previous = room.seq ?? 0
    const restored = await ledger.reconcileRoom(book, room)
    if (restored.seq > previous && writableCoordDb()) {
      // Only the uncommitted tail can contain intents without recipient records.
      for (const row of ledger.after(book, previous)) {
        registerInvitations(coordDb(), room, row, roomReports())
        if (!adopting && row.openingPost && row.postKey && row.postKey !== postingKey && row.intent !== 'notice') {
          // Wait for the enclosing checkpoint, including callers outside this service.
          void runLocked(() => {
            const current = findRoom(getState(), room.id)
            if (!current || current.seq < row.seq || !writableCoordDb()) return
            restoreOpeningPost(current, row)
          }).catch(error => warn('Could not recover earlier invitations', error))
        }
      }
    }
    Object.assign(room, restored)
  }

  async function appendRoomRow(room, entry) {
    const book = groupBook(room.id)
    try {
      if (ledger && ledger.lastSeq(book) !== (room.seq ?? 0)) await reconcileLedger(room)
      const record = { ...entry, roomId: room.id, seq: (room.seq ?? 0) + 1, ts: entry.ts ?? Date.now() }
      const row = ledger ? await ledger.appendDurable(book, record) : record
      room.seq = row.seq
      room.log = [...(room.log ?? []).slice(1 - ROOM_LOG_CACHE_MAX), row]
      if (!row.openingPost) publishRow(row)
      return row
    } catch (cause) {
      if (cause instanceof BotError) throw cause
      throw new BotError(['conflict', 'unknown-delivery'].includes(cause?.code) ? cause.code : 'unavailable', 'The group history could not be saved.')
    }
  }

  function publishRow(row) {
    onRoomRowsChanged(row.roomId, row)
    emitRoomEvent({ type: 'room-row', roomId: row.roomId, row })
  }

  function readRelayReceipt({ roomId, expectedRelaySessionId, requestId }) {
    const room = getState().rooms?.[roomId]
    if (!room || !expectedRelaySessionId || room.sessionId !== expectedRelaySessionId) return
    const row = ledger?.findByPostKey(groupBook(roomId), roomPostKey(roomId, { requestId, expectedRelaySessionId }))
    if (row && row.seq <= room.seq) return postReceipt(row, true)
  }

  async function readRelayCoverage({ roomId, expectedRelaySessionId, messageIds, contextIds = new Set() }) {
    const book = groupBook(roomId)
    const checkRoom = room => {
      if (!room || room.sessionId !== expectedRelaySessionId) {
        throw new BotError('stale', 'This group has moved to a different session.')
      }
    }
    const findRows = () => ledger.findRelayPosts(book, expectedRelaySessionId, messageIds, contextIds)
    const room = getState().rooms?.[roomId]
    checkRoom(room)
    let rows = findRows()
    if ((ledger.lastSeq(book) ?? 0) < room.seq || [...rows.values()].some(row => row.seq > room.seq)) {
      // A durable append can survive a failed room checkpoint. Recover the
      // original row and register its invitation before returning coverage.
      rows = await mutateRoom(roomId, async target => {
        checkRoom(target)
        await reconcileLedger(target)
        if ((ledger.lastSeq(book) ?? 0) < target.seq) {
          throw new BotError('unknown-delivery', 'The group delivery history could not be verified.')
        }
        return findRows()
      })
    }
    if (!rows) throw new BotError('stale', 'This group has moved to a different session.')
    if (contextIds.size) {
      const discarded = ledger.findRelayPosts(relayContextBook(roomId), expectedRelaySessionId, contextIds, contextIds)
      for (const [id, row] of discarded) if (!rows.has(id)) rows.set(id, row)
    }
    return rows
  }

  async function discardRelayContexts({ roomId, expectedRelaySessionId, messageIds }) {
    if (getState().rooms?.[roomId]?.sessionId !== expectedRelaySessionId) {
      throw new BotError('stale', 'This group has moved to a different session.')
    }
    const book = relayContextBook(roomId)
    return ledger.appendDurable(book, {
      seq: ledger.lastSeq(book) + 1, event: 'discard-relay-context',
      relaySessionId: expectedRelaySessionId, discardedRelayContextIds: messageIds,
    })
  }

  async function logRoomRow(roomId, entry) {
    return mutateRoom(roomId, (target) => appendRoomRow(target, {
      from: entry?.from ?? 'system',
      fromName: entry?.fromName ?? entry?.who ?? 'OmniMux Bots',
      route: entry?.route ?? roomVisible(),
      ...entry,
    }))
  }

  function readRoomHistory(roomId, { seq, beforeSeq, afterSeq, limit = DEFAULT_READ_LIMIT, query } = {}) {
    const stateObj = getState()
    const room = pickRoom(roomId, stateObj)
    if (!room) throw new BotError('not-found', `Group "${String(roomId ?? '')}" does not exist.`)
    const boundedLimit = Math.max(1, Math.min(MAX_READ_LIMIT, Number.isFinite(limit) ? Math.trunc(limit) : DEFAULT_READ_LIMIT))
    const bookRows = ledger?.records?.(groupBook(room.id))
    const rows = Array.isArray(bookRows) && bookRows.length > 0 ? bookRows : (room.log ?? [])

    if (trimString(query)) {
      const { results, hasMore } = searchGroupBook(rows, query, { limit: boundedLimit })
      return {
        roomId: room.id,
        name: room.name,
        seq: room.seq ?? 0,
        query: trimString(query),
        rows: results,
        hasMore,
      }
    }

    if (Number.isInteger(seq)) {
      const center = rows.findIndex(r => r.seq === seq)
      if (center === -1) {
        return { roomId: room.id, name: room.name, seq: room.seq ?? 0, rows: [], hasMore: false }
      }
      const half = Math.floor(boundedLimit / 2)
      const start = Math.max(0, center - half)
      const slice = rows.slice(start, start + boundedLimit)
      return {
        roomId: room.id,
        name: room.name,
        seq: room.seq ?? 0,
        rows: slice,
        hasMore: start > 0,
      }
    }

    let filtered = rows
    if (Number.isInteger(beforeSeq)) {
      filtered = filtered.filter(r => (r.seq ?? 0) < beforeSeq)
    }
    if (Number.isInteger(afterSeq)) {
      filtered = filtered.filter(r => (r.seq ?? 0) > afterSeq)
    }
    const hasMore = filtered.length > boundedLimit
    const slice = Number.isInteger(afterSeq)
      ? filtered.slice(0, boundedLimit)
      : filtered.slice(-boundedLimit)
    return {
      roomId: room.id,
      name: room.name,
      seq: room.seq ?? 0,
      rows: slice,
      hasMore,
    }
  }

  async function ensureMemberSession(room, bot, { forceRotateFrom, callerBotId } = {}) {
    if (!room || !bot) throw new BotError('invalid', 'Room and Bot are required.')
    // Delegation prepares the target before reserving its turn. Track it here
    // alongside ordered invitations and media fallback, even for concurrent calls.
    const controller = new AbortController()
    const cancel = () => controller.abort(new BotError('stale', 'The group or member stopped during preparation.'))
    const key = room.id + ':' + bot.id
    const releaseTarget = watchMemberRead(key, cancel)
    const releaseCaller = callerBotId && watchMemberRead(room.id + ':' + callerBotId, cancel)
    // Settings or another native caller can also start the shared resume.
    // After a stop, bound unknown reads by the room grace period. Neither
    // this deadline nor an explicit stop can interrupt a create or write.
    let timer
    if (memberStops.has(key) || memberStops.has(room.id)) {
      timer = setTimeout(() => controller.abort(new BotError('unavailable', 'Group session preparation timed out.')),
        graceMs > 0 ? graceMs : ROOM_WORK_GRACE_MS)
      timer.unref?.()
    }
    try {
      return await prepareMemberSession(room, bot, forceRotateFrom, controller.signal)
    } finally {
      clearTimeout(timer)
      releaseTarget()
      releaseCaller?.()
    }
  }

  async function prepareMemberSession(room, bot, forceRotateFrom, signal) {
    let sessionId = room.sessions?.[bot.id]
    let rotatedFrom
    if (!sessionId || (forceRotateFrom && sessionId === forceRotateFrom)) {
      const minted = `bot-room-${randomUUID()}`
      const res = await mutateRoom(room.id, (target) => {
        if (!target.sessions || typeof target.sessions !== 'object') target.sessions = {}
        if (!target.segments || typeof target.segments !== 'object') target.segments = {}
        const current = target.sessions[bot.id]
        if (forceRotateFrom) {
          if (current && current !== forceRotateFrom) {
            return { __skipSave: true, value: { sessionId: current, rotatedFrom: undefined } }
          }
          if (current) {
            if (!Array.isArray(target.segments[bot.id])) target.segments[bot.id] = []
            target.segments[bot.id].push({ sessionId: current, endedAt: Date.now() })
          }
          target.sessions[bot.id] = minted
          return { sessionId: minted, rotatedFrom: current }
        }
        if (!current) {
          target.sessions[bot.id] = minted
          return { sessionId: minted, rotatedFrom: undefined }
        }
        return { __skipSave: true, value: { sessionId: current, rotatedFrom: undefined } }
      }, { sessionId: minted })
      sessionId = res?.sessionId ?? minted
      rotatedFrom = res?.rotatedFrom
    }

    if (rotatedFrom) {
      await extraFolders?.clearWritableRoots?.(rotatedFrom)?.catch?.(() => {})
    }

    const latestRoom = findRoom(getState(), room.id) ?? room
    const workDir = latestRoom.workDir || bot.workDir || (bot.workspaceId ? undefined : getTeamDir?.()) || undefined
    await provisionSession(ctx, {
      sessionId,
      ...(workDir ? { cwd: workDir } : { workspaceId: bot.workspaceId }),
      title: `${latestRoom.name} (${bot.name})`,
      agentPreset: bot.agentPreset,
    }, signal)

    await runtimeConfig?.applyBotModel?.(bot, { sessions: [sessionId] })
    await runtimeConfig?.applyBotAgentPreset?.(bot, sessionId)
    await runtimeConfig?.applyPermission?.(bot, sessionId, latestRoom)
    const sessionObj = ctx.sessions?.get?.(sessionId) ?? ctx.agents?.get?.(sessionId)?.session ?? sessionId
    await extraFolders?.syncWritableRoots?.(sessionObj, effectiveRootsForMember(latestRoom, bot))
    return sessionId
  }

  async function ensureRoomSession(roomRef, { signal } = {}) {
    assertWritable(scheduler?.isReadOnly)
    const initialRoom = pickRoom(roomRef, getState())
    if (!initialRoom) throw new BotError('not-found', `Group "${String(roomRef ?? '')}" does not exist.`)
    const roomId = initialRoom.id
    if (roomSessionInflight.has(roomId)) {
      return roomSessionInflight.get(roomId)
    }

    const work = (async () => {
      const stateObj = getState()
      const room = findRoom(stateObj, roomId)
      if (!room) throw new BotError('not-found', `Group "${String(roomRef ?? '')}" does not exist.`)
      const targetLoc = resolveRoomTargetLocation(room, stateObj)
      if (!targetLoc.cwd && !targetLoc.workspaceId) {
        throw new BotError('workspace-not-found', 'A workspace or working directory is required.')
      }
      const expectedCwd = targetLoc.cwd ?? ctx.workspaceRegistry?.get?.(targetLoc.workspaceId)?.path

      let needsRotate = false
      if (room.sessionId) {
        const observed = await observe(ctx, room.sessionId, signal).catch(() => undefined)
        try {
          if (observed && expectedCwd && observed.header?.cwd
            && canonicalDir(observed.header.cwd) !== canonicalDir(expectedCwd)) {
            needsRotate = true
          }
        } finally {
          observed?.[Symbol.dispose]?.()
        }
      }

      let sessionId = room.sessionId
      let rotatedFrom
      let createdNow = false
      if (!sessionId || needsRotate) {
        const minted = `bot-room-relay-${randomUUID()}`
        const res = await mutateRoom(room.id, (target) => {
          if (!needsRotate && target.sessionId) {
            return { sessionId: target.sessionId, rotatedFrom: undefined, createdNow: false }
          }
          let oldId
          if (needsRotate && target.sessionId) {
            oldId = target.sessionId
            if (!Array.isArray(target.parts)) target.parts = []
            target.parts.push({ sessionId: oldId, endedAt: Date.now() })
          }
          target.sessionId = minted
          return { sessionId: minted, rotatedFrom: oldId, createdNow: true }
        }, { sessionId: minted })
        sessionId = res?.sessionId ?? minted
        rotatedFrom = res?.rotatedFrom
        createdNow = Boolean(res?.createdNow)
      }

      if (rotatedFrom) {
        await extraFolders?.clearWritableRoots?.(rotatedFrom)?.catch?.(() => {})
      }

      const latestRoom = findRoom(getState(), room.id) ?? room
      await provisionSession(ctx, {
        sessionId,
        ...(targetLoc.cwd ? { cwd: targetLoc.cwd } : { workspaceId: targetLoc.workspaceId }),
        title: latestRoom.name,
      }, signal)

      await runtimeConfig?.ensureVisionOrDefaultModel?.(sessionId)?.catch?.(() => {})

      const sessionObj = ctx.sessions?.get?.(sessionId) ?? ctx.agents?.get?.(sessionId)?.session ?? sessionId
      await extraFolders?.syncWritableRoots?.(sessionObj, effectiveRoomRoots(latestRoom))

      if (createdNow || rotatedFrom) {
        onStateChanged()
        emitRoomEvent({ type: 'room-updated', roomId: latestRoom.id, room: structuredClone(latestRoom) })
      }
      return { roomId: latestRoom.id, sessionId }
    })()

    roomSessionInflight.set(roomId, work)
    try {
      return await work
    } finally {
      if (roomSessionInflight.get(roomId) === work) {
        roomSessionInflight.delete(roomId)
      }
    }
  }

  function buildMemberPrompt(room, bot, { triggerText, senderLabel, routeKind, callId, callerName, files, extraContextTexts, throughSeq } = {}) {
    const stateObj = getState()
    const lastSeen = Number.isInteger(room.seen?.[bot.id]) ? room.seen[bot.id] : 0
    const allRows = ledger?.records?.(groupBook(room.id))
    const history = Array.isArray(allRows) && allRows.length > 0 ? allRows : (room.log ?? [])
    // Ordered speakers may read earlier replies, never the next invitation.
    const nextPost = throughSeq === undefined ? undefined : history.find(r => r.seq > throughSeq && r.openingPost)
    const rows = history.filter(r => (r.seq ?? 0) > lastSeen && (!nextPost || r.seq < nextPost.seq)).slice(-30)

    const blocks = []
    if (room.notice) {
      blocks.push(`<group_notice>\n${room.notice}\n</group_notice>`)
    }
    if (room.goal) {
      const g = room.goal
      blocks.push(`<group_goal status="${g.status}">\nTitle: ${g.title ?? ''}\nObjective: ${g.objective ?? g.goal ?? ''}\n</group_goal>`)
    }
    const membersList = (room.members ?? [])
      .map(id => {
        const member = stateObj.bots?.[id]
        if (!member) return id
        return `${member.name}${id === room.admin ? ' [admin]' : ''}`
      })
      .join(', ')
    blocks.push(`<group_context room="${room.name}" members="${membersList}" reply_mode="${room.mode ?? 'admin'}" />`)

    if (rows.length > 0) {
      const transcript = rows
        .map((r) => {
          const attSuffix = Array.isArray(r.files) && r.files.length > 0
            ? ` [attachments: ${r.files.map(f => f?.name || f?.kind || 'file').join(', ')}]`
            : ''
          return `[#${r.seq} ${r.fromName ?? r.from ?? 'system'}${r.route?.kind ? ` (${r.route.kind})` : ''}]: ${r.text ?? ''}${attSuffix}`
        })
        .join('\n')
      blocks.push(`<group_updates>\n${transcript}\n</group_updates>`)
    }

    const cleanExtraContexts = Array.isArray(extraContextTexts)
      ? extraContextTexts.map(s => trimString(s)).filter(Boolean)
      : []
    if (cleanExtraContexts.length > 0) {
      blocks.push(`<group_attachments_context>\n${cleanExtraContexts.join('\n\n')}\n</group_attachments_context>`)
    }

    const attachmentNames = normalizeRoomFiles(files).map(f => f.name).filter(Boolean)
    const effectiveTriggerText = trimString(triggerText)
      || (attachmentNames.length > 0 ? `[Attached: ${attachmentNames.join(', ')}]` : '')

    if (routeKind === 'call') {
      blocks.push(
        `Delegation call ${callId ?? ''} from ${callerName ?? senderLabel ?? 'teammate'} in group "${room.name}":\n${effectiveTriggerText}\n`
        + 'Reply directly with your findings or result to settle this delegation.',
      )
    } else if (routeKind === 'result') {
      blocks.push(triggerText ?? 'Synthesize the delegation results and respond to the group.')
    } else if (routeKind === 'goal') {
      blocks.push(triggerText ?? 'Continue advancing the group goal.')
    } else {
      blocks.push(
        `${senderLabel ?? 'User'} in group "${room.name}" invited you to respond:\n${effectiveTriggerText}\n`
        + 'If you have nothing to add, reply strictly with [PASS].',
      )
    }

    return {
      text: blocks.join('\n\n'),
      latestSeq: rows.length > 0 ? rows.at(-1).seq : (throughSeq ?? room.seq ?? lastSeen),
    }
  }

  function registerTurnListener() {
    if (typeof ctx.on !== 'function') return () => {}
    return ctx.on('session/event', async (sessionOrEvent, maybeEvent) => {
      try {
        const hasSessionArg = maybeEvent !== undefined
        const session = hasSessionArg ? sessionOrEvent : undefined
        const event = hasSessionArg ? maybeEvent : sessionOrEvent
        const sid = session?.id ?? session?.header?.id ?? event?.sessionId
        if (!sid || !event) return
        const waiter = sessionWaiters.get(sid)
        if (!waiter) return
        const kind = event.type ?? event.kind
        if (waiter.recheck) {
          if (kind === 'turn/end' || kind === 'turn/error' || kind === 'turn/cancelled' ||
              (waiter.jobs && (kind === 'job/settled' || (kind === 'user/message' && event.data?.source?.kind === 'tool-jobs')))) await waiter.recheck()
          return
        }
        if (waiter.jobs) {
          waiter.jobs.observe(event)
          const result = waiter.jobs.result()
          if (result) {
            if (result.status === 'running') return waiter.waitForJob(result.deadline)
            return await waiter.settle(result)
          }
        }
        if (kind === 'turn/start') {
          waiter.bound = false
          delete waiter.claimedTurn
          delete waiter.claimedId
          return
        }
        if (kind === 'user/message') {
          const src = event.data?.source
          if (src?.idempotencyKey === waiter.key || src?.rpcId === waiter.key) waiter.bound = true
          return
        }
        if (waiter.bound === false) {
          if (kind === 'agent/inbox/spliced' && waiter.claimedId &&
              event.data?.inserted?.some(m => m.id === waiter.claimedId &&
                (m.source?.idempotencyKey === waiter.key || m.source?.rpcId === waiter.key))) return waiter.hold()
          // Only an explicit rejection or stop can settle a claim without user/message.
          if (kind !== 'turn/end' || waiter.claimedTurn === undefined || waiter.claimedTurn !== event.data?.turn) return
          if (!['blocked', 'error', 'aborted'].includes(event.data?.reason?.kind)) return waiter.hold()
        }
        if (kind === 'assistant/message' || kind === 'text') {
          const rawContent = event.data?.message?.content ?? event.data?.message ?? event.text ?? event.content
          const chunk = typeof rawContent === 'string' ? rawContent : textOf(rawContent)
          if (chunk) waiter.chunks.push(chunk)
        } else if (kind === 'turn/end' || kind === 'turn/error' || kind === 'turn/cancelled') {
          const reasonKind = event.data?.reason?.kind
          if (reasonKind === 'interrupted' || (reasonKind === 'aborted' && !isExplicitRoomStop(event.data?.reason?.reason?.kind))) {
            return waiter.hold()
          }
          sessionWaiters.delete(sid)
          const status = kind === 'turn/cancelled' || reasonKind === 'aborted'
            ? 'stopped'
            : (kind === 'turn/error' || reasonKind === 'error' || reasonKind === 'blocked' ? 'failed' : 'done')
          await waiter.settle({
            status,
            text: waiter.chunks.join('') || (typeof event.text === 'string' ? event.text : ''),
            error: event.error ?? event.data?.reason?.error ?? undefined,
          })
        }
      } catch (error) {
        warn(`groups turn listener error: ${error?.message ?? String(error)}`)
      }
    })
  }

  const offTurnEvents = registerTurnListener()
  const offClaim = ctx.on?.('agent/inbox/claimed', ({ agent, message, turn } = {}) => {
    const waiter = sessionWaiters.get(agent?.id)
    if (waiter && !waiter.recheck && (message?.source?.idempotencyKey === waiter.key || message?.source?.rpcId === waiter.key)) {
      waiter.claimedTurn = turn
      waiter.claimedId = message.id
    }
  })
  // A rejected or failed preceding turn can leave the driver idle with our
  // message still queued. Let the driver finish any latched wake first.
  const offIdle = ctx.on?.('agent/status', ({ agent, status } = {}) => {
    if (status !== 'idle') return
    const waiter = sessionWaiters.get(agent?.id)
    if (!waiter) return
    queueMicrotask(() => {
      if (disposed || sessionWaiters.get(agent.id) !== waiter || ctx.agents?.get?.(agent.id) !== agent || agent.status !== 'idle') return
      const matches = m => m?.source?.idempotencyKey === waiter.key || m?.source?.rpcId === waiter.key
      if (agent.inbox?.nextTurn?.some(matches) || agent.inbox?.nextStep?.some(matches)) {
        void waiter.wake().catch(error => warn('Group queue wake failed', error))
      }
    })
  })

  // A caller may get a progress response before the turn ends. Keep the
  // member's slot until the actual waiter settles, including calls and goals.
  function runMemberTurn(input) {
    const key = input.roomId + ':' + input.botId
    const queueKey = 'turn:' + key
    const ready = roomQueues.get(queueKey) ?? Promise.resolve()
    const progress = { yielded: false, workId: input.workId }
    const isCurrent = memberStopGuard(input.roomId, input.botId)
    const stopped = () => {
      if (!disposed && input.workId) stopGroupWorks(input.roomId, [input.botId], 'Group member stopped', 'user', input.workId)
      return { status: 'stopped', text: '' }
    }
    const started = ready.then(async () => {
      if (!isCurrent()) return stopped()
      if (!input.restoreRow) return startMemberTurn(input, progress, isCurrent)
      // Reserve the member slot before reading a potentially slow transcript.
      const work = coordDb().getWork(input.workId)
      if (work?.status !== 'idle') return
      const room = findRoom(getState(), input.roomId)
      const restored = room && await awaitRecovery(key,
        signal => recoverInvitation(ctx, room, work, input.restoreRow, signal))
      if (!isCurrent()) return stopped()
      if (coordDb().getWork(input.workId)?.status !== 'idle') return
      if (!restored) return suspendDelivery(input.workId)
      return startMemberTurn(restored, progress, isCurrent)
    }).catch(error => {
      if (!disposed && input.routeKind === 'call' && input.workId && !input.recovery && writableCoordDb()) {
        const work = coordDb().getWork(input.workId)
        if (work && !TERMINAL_STATUSES.has(work.status)) {
          if (!failUnsentCall(work)) suspendDelivery(input.workId)
        }
      }
      if (!progress.yielded) throw error
      warn('Queued group turn failed', error)
    })
    const finished = started.then(() => activeSpeakers.get(key)?.completion, () => undefined)
    roomQueues.set(queueKey, finished)
    void finished.then(() => {
      if (roomQueues.get(queueKey) === finished) roomQueues.delete(queueKey)
    })
    // The caller's time budget includes time spent behind another turn.
    // Yielding must not release the recipient's slot or replace its waiter.
    const waitMs = input.waitGraceMs ?? graceMs
    if (waitMs <= 0 || input.recovery) return started
    const since = Date.now()
    let timer
    const grace = new Promise(resolve => {
      timer = setTimeout(() => {
        if (!isCurrent()) {
          resolve({ status: 'stopped', text: '' })
          return
        }
        progress.yielded = true
        const { roomId, botId, callId } = input
        const { workId, sessionId } = progress
        emitRoomEvent({ type: 'room-progress', roomId, botId, workId, callId, status: 'working', elapsedMs: Date.now() - since })
        resolve({ accepted: true, status: 'working', yielded: true, workId, callId, sessionId })
      }, waitMs)
      timer.unref?.()
    })
    return Promise.race([started, grace]).finally(() => clearTimeout(timer))
  }

  async function startMemberTurn({
    roomId,
    botId,
    triggerText,
    senderLabel,
    routeKind = 'invite',
    callId,
    parentWorkId,
    askedBy,
    callerName,
    workId: providedWorkId,
    recovery, resultSeqs, claimedInvitation,
    files,
    contentParts,
    extraContextTexts,
  }, progress, isCurrent) {
    if (!isCurrent()) return { status: 'stopped', text: '' }
    const stateObj = getState()
    const room = findRoom(stateObj, roomId)
    const bot = stateObj.bots?.[botId]
    if (!room || !bot || !(room.members ?? []).includes(botId)) {
      return { status: 'failed', text: '', error: 'Group or member not found.' }
    }

    const activeKey = `${roomId}:${botId}`
    if (routeKind === 'call' && providedWorkId && !recovery) {
      const work = coordDb().getWork(providedWorkId)
      if (!canDispatch(work, room) || room.sessions?.[botId] !== work.sessionId) {
        if (work && !TERMINAL_STATUSES.has(work.status)) failUnsentCall(work)
        return { status: 'stopped', text: '' }
      }
    }
    if (routeKind === 'invite' && providedWorkId && !recovery) {
      const work = coordDb().getWork(providedWorkId)
      if (work?.status !== (claimedInvitation ? 'running' : 'idle') || work.activeDeliveryKey || work.apiMeta?.attempted) {
        return { status: 'stopped', text: '' }
      }
      if (!canDispatch(work, room)) {
        coordDb().stopWork(providedWorkId, { reason: 'Group or recipient changed' })
        return { status: 'stopped', text: '' }
      }
    }
    const postKey = providedWorkId && coordDb()?.getWork(providedWorkId)?.meta?.postKey
    const opening = postKey && ledger?.findByPostKey(groupBook(roomId), postKey)
    const report = opening?.reportId && roomReports()?.getReportById(opening.reportId)
    const forReport = report?.status === 'tracking' && report.roomId === roomId &&
      opening.route?.to?.includes(botId) && (!report.ids || report.ids.includes(botId))
    const jobLimits = forReport ? { jobNoticeMs, jobTimeoutMs } : undefined
    const abortController = new AbortController()
    let activeMemberSessionId = recovery?.sessionId
    if (!activeMemberSessionId) {
      try {
        activeMemberSessionId = await ensureMemberSession(room, bot)
      } catch (error) {
        if (!isCurrent()) return { status: 'stopped', text: '' }
        throw error
      }
    }
    if (!isCurrent()) return { status: 'stopped', text: '' }

    let workId = providedWorkId
    if (!workId && writableCoordDb()) {
      const created = coordDb().createWork({
        botId,
        kind: 'room_work',
        originKind: 'group',
        roomId,
        logicalAddress: roomMemberAddress(roomId, botId),
        parentWorkId,
        status: 'idle',
        sessionId: activeMemberSessionId,
        workspaceDir: room.workDir || undefined,
        title: `${room.name}: ${bot.name}`,
        meta: { callId, askedBy, routeKind },
      })
      workId = created.work.workId
    }

    let deliveryKey = recovery?.activeDeliveryKey ?? `room-turn-${roomId}-${botId}-${randomUUID()}`
    const latestRoomSnap = findRoom(getState(), roomId) ?? room
    const { text: promptText, latestSeq } = recovery ? {} : buildMemberPrompt(latestRoomSnap, bot, {
      triggerText,
      senderLabel,
      routeKind,
      callId,
      callerName,
      files,
      extraContextTexts,
      throughSeq: routeKind === 'invite' && workId ? coordDb().getWork(workId)?.meta?.postSeq : undefined,
    })

    if (!recovery) await mutateRoom(roomId, (target) => {
      if (!target.seen || typeof target.seen !== 'object') target.seen = {}
      target.seen[botId] = Math.max(target.seen[botId] ?? 0, latestSeq ?? 0)
    })

    if (!isCurrent() || getState().rooms?.[roomId]?.sessions?.[botId] !== activeMemberSessionId ||
        (workId && !canDispatch(coordDb().getWork(workId), getState().rooms?.[roomId]))) {
      return { status: 'stopped', text: '' }
    }
    if (workId && !recovery) {
      const db = coordDb()
      db.transaction(() => {
        db.recordDirectDeliveryAttempt({ workId, idempotencyKey: deliveryKey, sessionId: activeMemberSessionId })
        db.updateApiMeta(workId, {
          attempted: true,
          ...(resultSeqs ? { synthesis: { deliveryKey, resultSeqs } } : {}),
        })
      })
    }

    progress.workId = workId
    progress.sessionId = activeMemberSessionId
    const turnState = {
      roomId,
      reportId: opening?.reportId,
      botId,
      sessionId: activeMemberSessionId,
      workId,
      callId,
      askedBy,
      startedAt: Date.now(),
      abortController,
      settled: false,
      mediaFallbackTried: false,
    }
    activeSpeakers.set(activeKey, turnState)
    emitRoomEvent({ type: 'room-speaker', roomId, botId, status: 'working', callId, workId })
    if (!recovery) await groupGoals()?.goalTaskWorking?.(roomId, botId)?.catch?.(() => {})
    if (!isCurrent() || abortController.signal.aborted) return { status: 'stopped', text: '' }

    const mediaParts = Array.isArray(contentParts) ? contentParts.filter(p => p && typeof p === 'object') : []
    const nonImageParts = mediaParts.filter(p => p.type !== 'image')
    const hasImageMedia = mediaParts.some(p => p.type === 'image')
    const attachmentNames = normalizeRoomFiles(files).map(f => f.name).filter(Boolean)
    const fallbackNote = attachmentNames.length > 0
      ? `\n\n[User attached file(s)/image(s): ${attachmentNames.join(', ')}]`
      : '\n\n[User attached image/file omitted for text-only model compatibility.]'
    const fallbackText = `${promptText}${fallbackNote}`

    let initialMediaMode = mediaParts.length > 0 ? 'all' : 'none'
    if (hasImageMedia) {
      // An ordered post also holds the room queue until this preparation
      // returns. A model catalog lookup may outlive a successful stop.
      const { signal } = abortController
      const interrupted = Promise.withResolvers()
      signal.addEventListener('abort', interrupted.resolve, { once: true })
      let supportsImages
      try {
        supportsImages = await Promise.race([
          runtimeConfig?.sessionSupportsImages?.(activeMemberSessionId, bot.model).catch?.(() => undefined),
          interrupted.promise,
        ])
      } finally {
        signal.removeEventListener('abort', interrupted.resolve)
      }
      if (supportsImages === false) {
        initialMediaMode = nonImageParts.length > 0 ? 'non-image' : 'none'
        turnState.mediaFallbackTried = nonImageParts.length === 0
      }
    }

    if (!isCurrent() || abortController.signal.aborted) return { status: 'stopped', text: '' }
    let settleTurnPromise
    const settledPromise = new Promise((resolve) => {
      settleTurnPromise = resolve
    })

    turnState.completion = settledPromise
    let dispatchMemberPrompt

    const retryTextOnlyFallback = async () => {
      turnState.mediaFallbackTried = true
      const poisonedSid = activeMemberSessionId
      sessionWaiters.delete(poisonedSid)
      const freshRoom = findRoom(getState(), roomId) ?? latestRoomSnap
      const nextSid = await ensureMemberSession(freshRoom, bot, { forceRotateFrom: poisonedSid })
      if (!isCurrent() || turnState.settled || abortController.signal.aborted) return
      activeMemberSessionId = nextSid
      turnState.sessionId = nextSid
      deliveryKey += '-fallback'
      if (workId) coordDb().recordDirectDeliveryAttempt({ workId, idempotencyKey: deliveryKey, sessionId: nextSid })
      dispatchMemberPrompt({ mediaMode: 'none', targetSessionId: nextSid, reqKey: deliveryKey })
    }

    // Bound both a silent producer and the gap between job/settled and
    // delivery of its notice. A slow answer is subject only to the total cap.
    let jobTimer
    let jobDeadline
    const clearJobTimer = () => clearTimeout(jobTimer)
    if (jobLimits) abortController.signal.addEventListener('abort', clearJobTimer, { once: true })
    const waitForJob = deadline => {
      if (jobDeadline === deadline) return
      clearJobTimer()
      jobDeadline = deadline
      const expire = () => {
        if (!disposed && !turnState.settled && sessionWaiters.get(activeMemberSessionId)?.key === deliveryKey) {
          return finalizeTurn({ status: 'stopped', stoppedByJob: true, error: 'Background job reply timed out' })
        }
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) return expire()
      jobTimer = setTimeout(expire, remaining)
      jobTimer.unref?.()
    }

    const replyKey = () => digest(['room-reply', workId, deliveryKey])
    const logReply = (entry, stoppedByRequest = false) => mutateRoom(roomId, async target => {
      if (!isCurrent() && !stoppedByRequest) return { __skipSave: true }
      const postKey = replyKey()
      const existing = ledger?.findByPostKey(groupBook(roomId), postKey)
      if (existing && existing.seq > (target.seq ?? 0)) await reconcileLedger(target)
      return existing ?? appendRoomRow(target, {
        ...entry, postKey, ...(forReport ? { replyForReportId: report.id } : {}),
      })
    })

    const commitTurn = async ({ status = 'done', text = '', error, stoppedByRequest = false, stoppedByJob = false } = {}) => {
      if (turnState.settled || disposed) return
      if (!isCurrent() && status !== 'stopped') {
        status = 'stopped'
        text = ''
      }
      if (status === 'failed' && mediaParts.length > 0 && !turnState.mediaFallbackTried && isUnsupportedMediaError(error)) {
        await retryTextOnlyFallback()
        return
      }
      clearJobTimer()
      turnState.settled = true
      if (activeSpeakers.get(activeKey) === turnState) activeSpeakers.delete(activeKey)
      if (sessionWaiters.get(activeMemberSessionId)?.key === deliveryKey) sessionWaiters.delete(activeMemberSessionId)

      const parsed = parseBotText(text)
      const currentRoom = findRoom(getState(), roomId)
      let loggedRow = null

      const synthesis = workId && writableCoordDb() ? coordDb().getWork(workId)?.apiMeta?.synthesis : null
      if (status === 'done' && synthesis?.deliveryKey === deliveryKey) {
        coordDb().transaction(() => {
          for (const seq of synthesis.resultSeqs) coordDb().ackInboxSeq(workId, seq)
        })
      }
      const openWaitsBefore = workId && writableCoordDb()
        ? coordDb().listWaits({ workId, status: 'open' }).filter(w => w.required)
        : []
      const unreadResultsBefore = workId && writableCoordDb() && openWaitsBefore.length === 0
        ? coordDb().listInbox(workId, { unreadOnly: true, includeNotes: false }).filter(m => m.kind === 'result' || m.kind === 'answer')
        : []
      const willParkOrSynthesize = status === 'done' && (openWaitsBefore.length > 0 || unreadResultsBefore.length > 0)

      if (status === 'done' && !parsed.passed && parsed.text && currentRoom) {
        const route = willParkOrSynthesize
          ? roomVisible()
          : classifyBotGroupSpeech({
              resultRef: undefined,
              activeCallId: callId,
              askedBy,
            })
        const mentions = parseMentions(parsed.text, (currentRoom.members ?? []).map(id => botOf?.(id)).filter(Boolean))
        loggedRow = await logReply({
          from: bot.id,
          fromName: bot.name,
          text: parsed.text,
          route,
          ...(callId ? { callId } : {}),
          ...(mentions.found.length ? { mentions: mentions.found.map(m => m.id) } : {}),
          ...(progress.yielded ? { lateReply: true } : {}),
        })
        if (!willParkOrSynthesize && isCurrent()) {
          await groupGoals()?.goalTaskReported?.(roomId, botId)?.catch?.(() => {})
        }
      } else if (status === 'done' && parsed.passed && currentRoom && !willParkOrSynthesize) {
        loggedRow = await logReply({
          from: bot.id,
          fromName: bot.name,
          text: '[PASS]',
          passed: true,
          kind: 'passed',
          route: roomVisible(),
          ...(callId ? { callId } : {}),
        })
      } else if (status === 'failed' && currentRoom) {
        const errText = errorTextOf(error, 'Turn failed')
        loggedRow = await logReply({
          from: bot.id,
          fromName: bot.name,
          text: `[Error: ${errText}]`,
          error: errText,
          kind: 'failed',
          route: roomVisible(),
          ...(callId ? { callId } : {}),
        })
        if (isCurrent()) await groupGoals()?.goalTaskReset?.(roomId, botId, errText)?.catch?.(() => {})
      } else if (status === 'stopped' && currentRoom && !currentRoom.stoppedAt && (isCurrent() || stoppedByRequest)) {
        loggedRow = await logReply({
          from: bot.id,
          fromName: bot.name,
          text: '[Stopped]',
          kind: 'stopped',
          route: roomVisible(),
          ...(callId ? { callId } : {}),
        }, stoppedByRequest)
      }

      if (status !== 'stopped' && !isCurrent()) {
        settleTurnPromise({ status: 'stopped', text: '', workId, callId })
        return
      }

      const wokenGroupParents = []
      const wokenOtherParents = []
      let needsSelfSynthesis = false

      if (workId && writableCoordDb()) {
        const db = coordDb()
        try {
          if (status === 'stopped') {
            const res = db.stopWork(workId, { reason: errorTextOf(error, 'Stopped'), by: stoppedByJob ? 'system' : 'user' })
            for (const pId of res?.wokenParents ?? []) {
              const pw = db.getWork(pId)
              if (pw?.kind === 'room_work' && pw.originKind === 'group') wokenGroupParents.push(pId)
              else wokenOtherParents.push(pId)
            }
          } else if (status === 'done') {
            const openWaits = db.listWaits({ workId, status: 'open' }).filter(w => w.required)
            const unreadResults = openWaits.length === 0
              ? db.listInbox(workId, { unreadOnly: true, includeNotes: false }).filter(m => m.kind === 'result' || m.kind === 'answer')
              : []
            if (openWaits.length > 0) {
              db.parkWaiting(workId)
            } else if (unreadResults.length > 0) {
              needsSelfSynthesis = true
            } else {
              const settled = db.settleWork({
                workId,
                outcome: 'done',
                summary: parsed.passed ? '[PASS]' : (parsed.text || status),
                force: true,
              })
              for (const pId of settled?.wokenParents ?? []) {
                const pw = db.getWork(pId)
                if (pw?.kind === 'room_work' && pw.originKind === 'group') wokenGroupParents.push(pId)
                else wokenOtherParents.push(pId)
              }
            }
          } else {
            const settled = db.settleWork({
              workId,
              outcome: 'failed',
              summary: errorTextOf(error, status),
              force: true,
            })
            for (const pId of settled?.wokenParents ?? []) {
              const pw = db.getWork(pId)
              if (pw?.kind === 'room_work' && pw.originKind === 'group') wokenGroupParents.push(pId)
              else wokenOtherParents.push(pId)
            }
          }
        } catch (err) {
          throw new BotError('unknown-delivery', 'Group settlement failed.', { cause: err })
        }
      }

      if (callId && progress.yielded && currentRoom && !parsed.passed && parsed.text) {
        emitRoomEvent({
          type: 'room-call-settled',
          roomId,
          callId,
          botId,
          status,
          route: roomVisible(),
        })
      }

      emitRoomEvent({ type: 'room-speaker', roomId, botId, status, callId, workId })
      const refreshed = findRoom(getState(), roomId)
      if (refreshed) {
        const worked = status === 'done' && !parsed.passed && Boolean(parsed.text)
        roomReports()?.recordRoundOnReports?.(refreshed, {
          replyForReportId: forReport ? report.id : undefined,
          worked,
          slots: [{ id: bot.id, worked }],
          passed: status === 'done' && parsed.passed ? [bot.name] : [],
          failed: status === 'failed' ? [bot.name] : [],
        })
      }
      await roomReports()?.settleRoomReports?.(roomId)
      const finalError = error === undefined || error === null ? error : errorTextOf(error)
      settleTurnPromise({ status, text: parsed.text, passed: parsed.passed, row: loggedRow, workId, callId, error: finalError })

      if (needsSelfSynthesis && workId) {
        void scheduleGroupParentWake(workId)
      }
      for (const pId of wokenGroupParents) {
        void scheduleGroupParentWake(pId)
      }
      for (const pId of wokenOtherParents) {
        void scheduler?.kickScheduler?.({ workId: pId })
      }
      if (writableCoordDb()) {
        const deferred = coordDb().listWorks({ botId, kind: 'room_work', roomId, status: 'queued', limit: 20 })
          .filter(w => w.originKind === 'group' && w.workId !== workId)
        for (const dw of deferred) {
          const hasUnread = coordDb().listInbox(dw.workId, { unreadOnly: true, includeNotes: false })
            .some(m => m.kind === 'result' || m.kind === 'answer')
          if (hasUnread) {
            void scheduleGroupParentWake(dw.workId)
          }
        }
      }
    }

    const holdTurn = () => {
      clearJobTimer()
      turnState.settled = true
      if (activeSpeakers.get(activeKey) === turnState) activeSpeakers.delete(activeKey)
      if (sessionWaiters.get(activeMemberSessionId)?.workId === workId) sessionWaiters.delete(activeMemberSessionId)
      settleTurnPromise({ status: 'needs_verification', workId, callId })
      if (workId && isCurrent()) suspendDelivery(workId)
    }

    // The driver may finish synchronously while the wake's flush is still
    // pending. A live result cannot replace that durability confirmation.
    let wakePending = false
    let earlyResult
    const finalizeTurn = async result => {
      if (wakePending && !result.stoppedByRequest) {
        earlyResult ??= result
        return
      }
      try {
        await commitTurn(result)
      } catch (error) {
        holdTurn()
        warn('The group reply requires verification', error)
      }
    }
    turnState.settle = finalizeTurn

    const wake = async () => {
      if (!isCurrent() || turnState.settled || turnState.rearmed) return
      if (ctx.agents?.get?.(activeMemberSessionId)?.status === 'running') return
      turnState.rearmed = true
      wakePending = true
      let woken = false
      try {
        discardStoppedMemberInput(roomId, botId, activeMemberSessionId)
        // A restart can find the original item still queued after a wake.
        // Record the exact key before touching the native inbox, as for delegates.
        const claimWake = () => {
          if (!isCurrent() || turnState.settled) return false
          if (!workId) return true
          const db = coordDb()
          const work = db.getWork(workId)
          if (work?.sessionId !== activeMemberSessionId || work.activeDeliveryKey !== deliveryKey ||
              work.apiMeta?.issuedQueueWakeKey === deliveryKey || !canDispatch(work, getState().rooms?.[roomId])) return false
          db.updateApiMeta(workId, { issuedQueueWakeKey: deliveryKey })
          return true
        }
        woken = await awaitRecovery(activeKey,
          () => wakeSingleQueuedInput(ctx, activeMemberSessionId, deliveryKey, undefined, claimWake))
      } catch (error) {
        warn('Could not resume the native group inbox', error)
      } finally {
        wakePending = false
      }
      if (turnState.settled || !isCurrent()) return
      if (!woken) holdTurn()
      else if (earlyResult) await finalizeTurn(earlyResult)
    }

    const registerWaiter = (targetSessionId) => {
      sessionWaiters.set(targetSessionId, {
        roomId,
        botId,
        workId,
        callId,
        key: deliveryKey,
        jobs: jobLimits ? createRoomJobTracker(targetSessionId, deliveryKey, jobLimits) : undefined,
        waitForJob,
        bound: false,
        chunks: [],
        wake: recovery ? () => roomProbes(roomId, wake) : wake,
        hold: holdTurn,
        settle: finalizeTurn,
      })
    }

    dispatchMemberPrompt = ({ mediaMode, targetSessionId = activeMemberSessionId, reqKey }) => {
      const effectiveParts = mediaMode === 'all' ? mediaParts : (mediaMode === 'non-image' ? nonImageParts : [])
      const messageText = mediaMode === 'all' || !mediaParts.length ? promptText : fallbackText
      registerWaiter(targetSessionId)
      Promise.resolve()
        .then(() => deliverPrompt(ctx, {
          sessionId: targetSessionId,
          requestId: reqKey,
          text: messageText,
          ...(effectiveParts.length > 0
            ? { content: [{ type: 'text', text: messageText }, ...effectiveParts] }
            : {}),
          mode: 'wait',
          source: {
            kind: BOTS_SOURCE_KIND,
            botId,
            roomId,
            ...(callId ? { callId } : {}),
            ...(workId ? { coordWorkId: workId } : {}),
          },
          signal: abortController.signal,
          canSend: () => {
            if (!isCurrent()) return false
            discardStoppedMemberInput(roomId, botId, targetSessionId)
            return true
          },
        }))
        .then(async (res) => {
          if (turnState.settled) return
          if (res?.deferred === true || sessionWaiters.get(targetSessionId)?.jobs?.result()) return
          if (res && (typeof res.text === 'string' || res.status || res.ok !== undefined)) {
            const textOut = typeof res.text === 'string'
              ? res.text
              : (headOf(res) ?? sessionWaiters.get(targetSessionId)?.chunks?.join('') ?? '')
            const outcomeStatus = res.ok === false || res.error ? 'failed' : 'done'
            await finalizeTurn({ status: outcomeStatus, text: textOut, error: res.error })
          }
        })
        .catch(async (err) => {
          if (turnState.settled) return
          if (err?.delivered) {
            holdTurn()
            return
          }
          const isAbort = err?.name === 'AbortError' || abortController.signal.aborted
          await finalizeTurn({
            status: isAbort ? 'stopped' : 'failed',
            text: sessionWaiters.get(targetSessionId)?.chunks?.join('') ?? '',
            error: isAbort ? errorTextOf(err, 'Stopped') : err,
          })
        })
    }

    if (recovery) {
      // Install before the final read so completion during startup is not missed.
      const recheck = async () => {
        const isCurrentTurn = () => isCurrent() && !turnState.settled
        if (!isCurrentTurn()) return
        const proof = await readTurn(activeKey, activeMemberSessionId, deliveryKey, isCurrentTurn, jobLimits).catch(() => undefined)
        if (!isCurrentTurn()) return
        if (!proof) return holdTurn()
        if (proof.status === 'queued') return wake()
        if (proof.deadline !== undefined) return waitForJob(proof.deadline)
        if (!TERMINAL_STATUSES.has(proof.status)) return
        // A previously issued wake can still be running during adoption.
        // Confirm its writer at the final read, including later turn events.
        if (proof.liveHeader && (turnState.rearmed || recovery.apiMeta?.issuedQueueWakeKey === deliveryKey)) {
          const live = ctx.sessions?.get?.(activeMemberSessionId)
          if (live?.header !== proof.liveHeader) return holdTurn()
          const saved = await awaitRecovery(activeKey, () => ctx.sessions.flush(live)).catch(error => {
            warn('Could not verify the previous group wake', error)
            return false
          })
          if (!isCurrentTurn()) return
          if (saved !== true || ctx.sessions.get(activeMemberSessionId) !== live) return holdTurn()
        }
        await finalizeTurn(proof)
      }
      // A terminal event can arrive inside wake(). Re-read it in this
      // room's current slot before allowing the next post to overtake it.
      let probing = false
      let pending = false
      const checkTurn = async () => {
        probing = true
        try {
          do {
            pending = false
            await recheck()
          } while (pending && !turnState.settled)
        } finally {
          probing = false
        }
      }
      registerWaiter(activeMemberSessionId)
      sessionWaiters.get(activeMemberSessionId).recheck = () => {
        if (probing) {
          pending = true
          return
        }
        return roomProbes(roomId, checkTurn)
      }
      await checkTurn()
      return { status: turnState.settled ? coordDb().getWork(workId).status : 'running' }
    }
    dispatchMemberPrompt({ mediaMode: initialMediaMode, targetSessionId: activeMemberSessionId, reqKey: deliveryKey })

    return settledPromise
  }

  // Only calls created with the atomic attempt marker can prove no handoff
  // occurred. End those explicitly so the parent can act on the failure.
  function failUnsentCall(work) {
    if (!work.meta?.callSeq || work.activeDeliveryKey || work.apiMeta?.attempted) return false
    const result = coordDb().settleWork({
      workId: work.workId, outcome: 'failed', summary: 'Group delegation interrupted before dispatch.', force: true,
    })
    for (const id of result.wokenParents) void scheduleGroupParentWake(id)
    return true
  }

  async function scheduleGroupParentWake(parentWorkId) {
    if (adopting && parentWorkId) {
      startupWakes.add(parentWorkId)
      return
    }
    if (disposed || !parentWorkId || wakingParents.has(parentWorkId) || !writableCoordDb()) return
    const db = coordDb()
    const parentWork = db.getWork(parentWorkId)
    if (!parentWork || !['running', 'idle', 'queued', 'waiting'].includes(parentWork.status)) return
    if (parentWork.kind !== 'room_work' || parentWork.originKind !== 'group') return
    if (isMemberStopping(parentWork.roomId, parentWork.botId)) return
    const openWaits = db.listWaits({ workId: parentWorkId, status: 'open' }).filter(w => w.required)
    if (openWaits.length > 0) {
      if (!parentWork.activeDeliveryKey && (parentWork.status === 'running' || parentWork.status === 'queued')) {
        db.parkWaiting(parentWorkId)
      }
      return
    }
    const unreadResults = db.listInbox(parentWorkId, { unreadOnly: true, includeNotes: false })
      .filter(m => m.kind === 'result' || m.kind === 'answer')
    if (unreadResults.length === 0) return
    const room = findRoom(getState(), parentWork.roomId)
    const bot = getState().bots?.[parentWork.botId]
    if (!room || !bot || !(room.members ?? []).includes(bot.id)) {
      db.stopWork(parentWorkId, { reason: 'Group or caller left before late results arrived' })
      return
    }
    if (isSpeakingInRoom(bot.id, room.id)) return
    wakingParents.add(parentWorkId)
    try {
      if (parentWork.status === 'waiting' || parentWork.status === 'idle') {
        db.requeueInterruptedWork(parentWorkId, { reason: 'group_wake' })
      }
      const latest = db.getWork(parentWorkId)
      if (latest?.status === 'queued') {
        db.claimReady({ workId: parentWorkId, owner: 'groups:round' })
      }
      const lines = unreadResults.map((msg) => {
        const peerName = botOf?.(msg.senderBotId)?.name ?? 'Teammate'
        const outcome = msg.payload?.outcome ?? 'done'
        const body = msg.bodyPreview || msg.payload?.renderedText || outcome
        return `- ${peerName} (${outcome}): ${body}`
      })
      const triggerText = [
        `Delegation results received in group "${room.name}":`,
        ...lines,
        '',
        'Synthesize these results and provide your final response to the group.',
      ].join('\n')
      await runMemberTurn({
        roomId: room.id,
        botId: bot.id,
        triggerText,
        senderLabel: 'Delegation Results',
        routeKind: 'result',
        resultSeqs: unreadResults.map(m => m.seq),
        callId: parentWork.meta?.callId,
        parentWorkId: parentWork.parentWorkId,
        askedBy: parentWork.meta?.askedBy ?? parentWork.meta?.callerBotId,
        workId: parentWorkId,
        waitGraceMs: 0,
      })
    } catch (error) {
      suspendDelivery(parentWorkId)
      warn('Group result delivery requires verification', error)
    } finally {
      wakingParents.delete(parentWorkId)
    }
  }

  function enqueueRoomWork(roomId, fn) {
    const prev = roomQueues.get(roomId) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    roomQueues.set(roomId, next)
    const cleanup = () => {
      if (roomQueues.get(roomId) === next) roomQueues.delete(roomId)
    }
    next.then(cleanup, cleanup)
    return next
  }

  async function wakeInvitedSpeakers({ room, inviteRoute, postKey, triggerText, senderLabel, ordered = false, files, contentParts, extraContextTexts }) {
    const stateObj = getState()
    const memberBots = (room.members ?? []).map(id => stateObj.bots?.[id]).filter(Boolean)
    const recipients = addressedMembers(inviteRoute, memberBots, null)
    if (recipients.length === 0) return []

    const runOne = (bot) => queueInvitation({
      workId: invitationId(postKey, bot.id),
      roomId: room.id,
      botId: bot.id,
      triggerText,
      senderLabel,
      routeKind: 'invite',
      files,
      contentParts,
      extraContextTexts,
    })

    if (ordered || inviteRoute.ordered) {
      const results = []
      await enqueueRoomWork(room.id, async () => {
        for (const bot of recipients) {
          const latestRoom = findRoom(getState(), room.id)
          if (!latestRoom || latestRoom.stoppedAt) break
          results.push(await runOne(bot))
        }
      })
      return results
    }

    return Promise.all(recipients.map(runOne))
  }

  async function createGroup({
    name,
    members,
    admin,
    reply_mode,
    mode,
    notice,
    work_dir,
    workDir,
    extra_dirs,
    extraDirs,
    permission,
    section,
    sectionId,
    avatar,
  } = {}, { exec, actor } = {}) {
    assertWritable(scheduler?.isReadOnly)
    if (permission !== undefined && actor !== undefined && actor !== 'user') {
      throw new BotError('forbidden', 'Only the user can change Bot permission settings.')
    }
    const stateObj = getState()
    const memberIds = validateMembers(members, stateObj)
    const hasExplicitName = trimString(name) !== ''
    const cleanName = hasExplicitName
      ? validateRoomName(name, stateObj)
      : autoRoomName(memberIds, stateObj)
    let adminId = memberIds[0]
    if (admin !== undefined && admin !== null && trimString(admin) !== '') {
      const adminBot = resolveMemberBot(stateObj, admin)
      if (!adminBot || !memberIds.includes(adminBot.id)) {
        throw new BotError('invalid', 'Group admin must be one of the group members.')
      }
      adminId = adminBot.id
    }
    const resolvedMode = validateReplyMode(reply_mode ?? mode)
    const cleanNotice = validateNotice(notice)
    const resolvedPermission = validatePermission(permission, { actor })
    const { workDir: cleanDir, extraDirs: cleanExtras } = await resolveRoomWorkDirs(work_dir ?? workDir, extra_dirs ?? extraDirs, stateObj)
    const workingSections = structuredClone(stateObj.sections ?? [])
    const workingState = { ...stateObj, sections: workingSections }
    const resolvedSectionId = roster?.resolveSectionInput?.(workingState, { section, sectionId })
    const sectionsChanged = resolvedSectionId && workingSections.length !== (stateObj.sections ?? []).length

    if (exec) {
      const who = { en: `group "${cleanName}"`, zh: `群聊「${cleanName}」` }
      if (cleanDir) {
        await extraFolders?.approveFolder?.(exec, { path: cleanDir, who })
      }
      if (cleanExtras.length > 0) {
        await extraFolders?.approveExtraDirs?.(exec, { paths: cleanExtras, before: [], who })
      }
    }

    const roomId = `room-${randomUUID().slice(0, 8)}`
    const room = {
      id: roomId,
      name: cleanName,
      named: hasExplicitName,
      members: memberIds,
      admin: adminId,
      mode: resolvedMode,
      ...(cleanNotice ? { notice: cleanNotice } : {}),
      ...(cleanDir ? { workDir: cleanDir } : {}),
      ...(cleanExtras.length > 0 ? { extraDirs: cleanExtras } : {}),
      permission: resolvedPermission,
      ...(resolvedSectionId ? { sectionId: resolvedSectionId } : {}),
      ...(avatar && typeof avatar === 'object' ? { avatar } : {}),
      sessions: {},
      segments: {},
      seq: 0,
      log: [],
      seen: {},
      tasks: {},
      todos: [],
      pastGoals: [],
      createdAt: Date.now(),
    }

    await mutateState((draft) => {
      if (sectionsChanged) draft.sections = workingSections
      draft.rooms[roomId] = room
    })
    onStateChanged()
    emitRoomEvent({ type: 'room-created', roomId, room: structuredClone(room) })
    try {
      const ensured = await ensureRoomSession(roomId)
      if (ensured?.sessionId) {
        const freshRoom = findRoom(getState(), roomId)
        if (freshRoom) return structuredClone(freshRoom)
      }
    } catch (err) {
      warn(`groups: initial relay provisioning deferred for "${roomId}": ${err?.message ?? String(err)}`)
    }
    return structuredClone(room)
  }

  async function updateGroup(roomRef, patch = {}, { exec, actor } = {}) {
    assertWritable(scheduler?.isReadOnly)
    if (patch?.permission !== undefined && actor !== undefined && actor !== 'user') {
      throw new BotError('forbidden', 'Only the user can change Bot permission settings.')
    }
    const stateObj = getState()
    const existing = pickRoom(roomRef, stateObj)
    if (!existing) throw new BotError('not-found', `Group "${String(roomRef ?? '')}" does not exist.`)

    const nextName = patch.name !== undefined ? validateRoomName(patch.name, stateObj, existing.id) : existing.name
    let nextMembers = patch.members !== undefined ? validateMembers(patch.members, stateObj) : [...(existing.members ?? [])]
    if (Array.isArray(patch.add_members) && patch.add_members.length > 0) {
      for (const ref of patch.add_members) {
        const bot = resolveMemberBot(stateObj, ref)
        if (!bot) throw new BotError('not-found', `Bot "${String(ref ?? '')}" was not found.`)
        if (bot.private) throw new BotError('forbidden', `Private Bot "${bot.name}" cannot join a group chat.`)
        if (!nextMembers.includes(bot.id)) nextMembers.push(bot.id)
      }
    }
    if (Array.isArray(patch.remove_members) && patch.remove_members.length > 0) {
      const toRemove = new Set()
      for (const ref of patch.remove_members) {
        const bot = resolveMemberBot(stateObj, ref)
        toRemove.add(bot?.id ?? trimString(ref))
      }
      nextMembers = nextMembers.filter(id => !toRemove.has(id))
    }
    if (nextMembers.length < MIN_GROUP_MEMBERS || nextMembers.length > MAX_GROUP_MEMBERS) {
      throw new BotError('invalid', `Group must have between ${MIN_GROUP_MEMBERS} and ${MAX_GROUP_MEMBERS} members (got ${nextMembers.length}).`)
    }
    privacy?.checkNoPrivate?.(nextMembers)

    let nextAdmin = existing.admin
    if (patch.admin !== undefined) {
      const rawAdmin = typeof patch.admin === 'string' ? trimString(patch.admin).toLowerCase() : ''
      if (patch.admin === null || rawAdmin === '' || rawAdmin === 'none' || rawAdmin === 'nobody' || rawAdmin === 'null') {
        nextAdmin = null
      } else {
        const adminBot = resolveMemberBot(stateObj, patch.admin)
        if (!adminBot || !nextMembers.includes(adminBot.id)) {
          throw new BotError('invalid', 'Group admin must be one of the group members.')
        }
        nextAdmin = adminBot.id
      }
    } else if (nextAdmin && !nextMembers.includes(nextAdmin)) {
      nextAdmin = nextMembers[0]
    }

    const nextMode = (patch.reply_mode !== undefined || patch.mode !== undefined)
      ? validateReplyMode(patch.reply_mode ?? patch.mode)
      : (existing.mode ?? 'admin')
    const nextNotice = patch.notice !== undefined ? validateNotice(patch.notice) : (existing.notice ?? '')
    const nextPermission = patch.permission !== undefined
      ? validatePermission(patch.permission, { actor })
      : (existing.permission ?? 'default')

    const nextDirInput = patch.work_dir !== undefined ? patch.work_dir : (patch.workDir !== undefined ? patch.workDir : existing.workDir)
    const nextExtraInput = patch.extra_dirs !== undefined ? patch.extra_dirs : (patch.extraDirs !== undefined ? patch.extraDirs : existing.extraDirs)
    const { workDir: cleanDir, extraDirs: cleanExtras } = await resolveRoomWorkDirs(nextDirInput, nextExtraInput, stateObj)

    if (exec) {
      const who = { en: `group "${nextName}"`, zh: `群聊「${nextName}」` }
      if (cleanDir && cleanDir !== existing.workDir) {
        await extraFolders?.approveFolder?.(exec, { path: cleanDir, who })
      }
      if (cleanExtras.length > 0) {
        await extraFolders?.approveExtraDirs?.(exec, { paths: cleanExtras, before: existing.extraDirs ?? [], who })
      }
    }

    const hasSectionPatch = patch.section !== undefined || patch.sectionId !== undefined
    const workingSections = hasSectionPatch ? structuredClone(stateObj.sections ?? []) : null
    const nextSectionId = hasSectionPatch
      ? roster?.resolveSectionInput?.({ ...stateObj, sections: workingSections }, { section: patch.section, sectionId: patch.sectionId })
      : existing.sectionId
    const sectionsChanged = Boolean(hasSectionPatch && workingSections && workingSections.length !== (stateObj.sections ?? []).length)

    const removedMembers = (existing.members ?? []).filter(id => !nextMembers.includes(id))
    const saveMembership = () => mutateState((draft) => {
      if (sectionsChanged) draft.sections = workingSections
      const target = draft.rooms?.[existing.id]
      if (!target) return undefined
      target.name = nextName
      if (patch.name !== undefined) target.named = true
      target.members = nextMembers
      target.admin = nextAdmin
      target.mode = nextMode
      if (nextNotice) target.notice = nextNotice
      else delete target.notice
      target.permission = nextPermission
      if (cleanDir) target.workDir = cleanDir
      else delete target.workDir
      target.extraDirs = cleanExtras
      if (hasSectionPatch) {
        if (nextSectionId) target.sectionId = nextSectionId
        else delete target.sectionId
      }
      if (patch.avatar !== undefined) {
        if (patch.avatar && typeof patch.avatar === 'object') target.avatar = patch.avatar
        else delete target.avatar
      }
      for (const removedId of removedMembers) {
        if (target.sessions) delete target.sessions[removedId]
        if (target.segments) delete target.segments[removedId]
        if (target.seen) delete target.seen[removedId]
        if (target.memberDirs) delete target.memberDirs[removedId]
      }
      return structuredClone(target)
    })

    // Keep every departing member fenced through the roster commit, including
    // while a different member's native cancellation is still pending.
    const updatedRoom = await withStoppingMembers(existing.id, removedMembers, async () => {
      if (removedMembers.length) {
        assertStopped(await stopMembers(existing.id, removedMembers, 'Removed from group'))
        for (const id of removedMembers) {
          const sid = existing.sessions?.[id]
          if (sid) extraFolders?.clearWritableRoots?.(sid)
        }
      }
      return saveMembership()
    })

    for (const removedId of removedMembers) {
      await groupGoals()?.goalMemberRemoved?.(existing.id, removedId)?.catch?.(() => {})
      await groupTasks()?.cancelMemberTasks?.(existing.id, removedId, 'Removed from group')?.catch?.(() => {})
    }
    if (!nextAdmin && existing.admin) {
      await groupGoals()?.goalAdminCleared?.(existing.id, 'Group admin was cleared')?.catch?.(() => {})
    }

    for (const botId of updatedRoom?.members ?? []) {
      const sid = updatedRoom.sessions?.[botId]
      const bot = getState().bots?.[botId]
      if (sid && bot) {
        await runtimeConfig?.applyPermission?.(bot, sid, updatedRoom)
        const sessionObj = ctx.sessions?.get?.(sid) ?? ctx.agents?.get?.(sid)?.session ?? sid
        await extraFolders?.syncWritableRoots?.(sessionObj, effectiveRootsForMember(updatedRoom, bot))
      }
    }

    let finalRoom = updatedRoom
    if (updatedRoom?.sessionId) {
      if (updatedRoom.workDir !== existing.workDir) {
        try {
          await ensureRoomSession(existing.id)
          finalRoom = findRoom(getState(), existing.id) ?? updatedRoom
        } catch (err) {
          warn(`groups: relay rotation deferred for "${existing.id}": ${err?.message ?? String(err)}`)
        }
      } else {
        if (updatedRoom.name !== existing.name) {
          await ctx.sessionController?.rename?.({ sessionId: updatedRoom.sessionId, title: updatedRoom.name })?.catch?.(() => {})
        }
        const roomSessionObj = ctx.sessions?.get?.(updatedRoom.sessionId)
          ?? ctx.agents?.get?.(updatedRoom.sessionId)?.session
          ?? updatedRoom.sessionId
        await extraFolders?.syncWritableRoots?.(roomSessionObj, effectiveRoomRoots(updatedRoom))
      }
    }

    onStateChanged()
    emitRoomEvent({ type: 'room-updated', roomId: existing.id, room: structuredClone(finalRoom) })
    return structuredClone(finalRoom)
  }

  async function deleteGroup(roomRef) {
    assertWritable(scheduler?.isReadOnly)
    const stateObj = getState()
    const existing = pickRoom(roomRef, stateObj)
    if (!existing) throw new BotError('not-found', `Group "${String(roomRef ?? '')}" does not exist.`)

    await withStoppingMembers(existing.id, existing.members, async () => {
      await stopRoomWork(existing.id, { reason: 'Group deleted', quiet: true })
      await roomReports()?.forgetRoomReports?.(existing)
      if (existing.sessionId) {
        await extraFolders?.clearWritableRoots?.(existing.sessionId)
      }
      for (const sid of Object.values(existing.sessions ?? {})) {
        if (sid) await extraFolders?.clearWritableRoots?.(sid)
      }
      ledger?.drop?.(groupBook(existing.id))
      ledger?.drop?.(relayContextBook(existing.id))

      await mutateState((draft) => {
        if (draft.rooms) delete draft.rooms[existing.id]
      })
    }, { all: true })
    await onGroupDeleted?.(existing)
    onStateChanged()
    emitRoomEvent({ type: 'room-deleted', roomId: existing.id })
    return { deleted: true, roomId: existing.id, name: existing.name }
  }

  async function postUserMessage({
    requestId, expectedRelaySessionId, relayMessageIds, discardedRelayContextIds,
    roomId,
    text,
    files,
    contentParts,
    extraContextTexts,
    authorName = 'User',
    fromBotId = null,
    intent = 'chat',
    to,
    via,
    report_back = false,
    callerWorkId,
    fromSessionId,
  } = {}) {
    assertWritable(scheduler?.isReadOnly)
    const stateObj = getState()
    const room = pickRoom(roomId, stateObj)
    if (!room) throw new BotError('not-found', `Group "${String(roomId ?? '')}" does not exist.`)
    const cleanText = trimString(text)
    const cleanFiles = normalizeRoomFiles(files)
    const cleanParts = Array.isArray(contentParts) ? contentParts.filter(p => p && typeof p === 'object') : []
    const cleanExtras = Array.isArray(extraContextTexts)
      ? extraContextTexts.map(s => trimString(s)).filter(Boolean)
      : []
    if (!cleanText && cleanFiles.length === 0 && cleanParts.length === 0 && cleanExtras.length === 0) {
      throw new BotError('invalid', 'Message text or attachments are required.')
    }

    const postKey = roomPostKey(room.id, { requestId, expectedRelaySessionId, fromBotId, fromSessionId })
    const postDigest = digest([cleanText, cleanFiles, cleanParts, cleanExtras, intent, to, report_back, via])
    const receipt = await mutateRoom(room.id, async (target, draft) => {
      if (expectedRelaySessionId && expectedRelaySessionId !== target.sessionId) {
        throw new BotError('stale', 'This group has moved to a different session.')
      }
      if (fromBotId) {
        const owner = ownerOf?.(fromSessionId)
        if (!owner || owner.blocked || owner.bot?.id !== fromBotId || draft.bots[fromBotId]?.private ||
            (!isMain?.(fromBotId) && !target.members.includes(fromBotId))) {
          throw new BotError('forbidden', 'This Bot can no longer post to the group.')
        }
      }
      if (!writableCoordDb()) throw new BotError('unavailable', 'Group delivery storage is unavailable.')
      const stored = ledger.findByPostKey(groupBook(target.id), postKey)
      if (stored) {
        if (stored.postDigest !== postDigest) throw new BotError('conflict', 'Group request ID already used for different content.')
        if (stored.seq <= (target.seq ?? 0)) return { __skipSave: true, value: postReceipt(stored, true) }
        await reconcileLedger(target, postKey)
        return postReceipt(stored)
      }
      const members = target.members.map(id => draft.bots[id]).filter(Boolean)
      const explicit = Array.isArray(to) ? to.map(ref => resolveMemberBot(draft, ref)).filter(b => b && target.members.includes(b.id)) : []
      const route = intent === 'notice' ? roomVisible() : resolveUserInvite({
        members, adminId: target.admin, mode: target.mode ?? 'admin',
        mentions: explicit.length ? { all: false, found: explicit } : parseMentions(cleanText, members),
      })
      if (memberStops.get(target.id)?.pending || route.to?.some(id => isMemberStopping(target.id, id))) {
        throw new BotError('conflict', 'The group or recipient is stopping. Try sending again after it has stopped.')
      }
      const reportId = intent === 'request' && report_back === true ? randomUUID() : undefined
      if (reportId && !fromBotId) throw new BotError('invalid', 'report_back requires a calling Bot session.')
      delete target.stoppedAt
      delete target.idlePaused
      const caller = fromSessionId ? ownerOf?.(fromSessionId) : undefined
      const reportOrigin = reportId ? {
        parentWorkId: callerWorkId, fromTaskId: caller?.task?.id, fromRoomId: caller?.room?.id,
      } : undefined
      const row = await appendRoomRow(target, {
        from: fromBotId ?? 'user', fromName: authorName, text: cleanText,
        openingPost: true, postKey, postDigest, route, intent,
        ...(via !== undefined ? { via } : {}),
        ...(cleanFiles.length ? { files: cleanFiles } : {}),
        ...(cleanExtras.length || cleanParts.length ? { contextDigest: digest([cleanParts, cleanExtras]) } : {}),
        relaySessionId: target.sessionId,
        ...(expectedRelaySessionId && relayMessageIds?.length ? { relayMessageIds } : {}),
        ...(expectedRelaySessionId && discardedRelayContextIds?.length ? { discardedRelayContextIds } : {}),
        ...(reportId ? { reportId, reportOrigin, reportWorkId: 'room-report:' + reportId, scopedReport: explicit.length > 0 } : {}),
      })
      registerInvitations(coordDb(), target, row, roomReports())
      return postReceipt(row)
    })
    if (!receipt) throw new BotError('not-found', 'This group no longer exists.')
    if (receipt.reportBack) receipt.reportBack = roomReports()?.getReportById(receipt.reportBack.id) ?? receipt.reportBack
    if (receipt.replay) return receipt
    const { row, route } = receipt
    publishRow(row)
    await groupGoals()?.goalUserMessage?.(room.id)?.catch?.(err => warn('Group goal update failed', err))
    if (intent !== 'notice') {
      const latestRoom = findRoom(getState(), room.id)
      if (!latestRoom) throw new BotError('stale', 'Group was deleted during delivery.')
      roomReports()?.enterLate?.(row.reportId ?? room.id)
      void wakeInvitedSpeakers({
        room: latestRoom, inviteRoute: route, postKey,
        triggerText: cleanText, senderLabel: authorName, ordered: Boolean(route?.ordered),
        files: cleanFiles, contentParts: cleanParts, extraContextTexts: cleanExtras,
      }).catch(err => warn('Group delivery failed', err)).finally(() => {
        roomReports()?.leaveLate?.(row.reportId ?? room.id)
        void roomReports()?.settleRoomReports?.(room.id)?.catch(err => warn('Group report failed', err))
      })
    } else {
      await roomReports()?.settleRoomReports?.(room.id)
    }
    return receipt
  }

  async function callInGroup({
    roomId,
    callerBot,
    targetBot,
    text,
    parentWorkId,
    follows,
  }) {
    assertWritable(scheduler?.isReadOnly)
    const stateObj = getState()
    const room = findRoom(stateObj, roomId)
    if (!room) throw new BotError('not-found', `Group "${String(roomId ?? '')}" does not exist.`)
    if (!callerBot || !(room.members ?? []).includes(callerBot.id)) {
      throw new BotError('forbidden', `Caller Bot "${callerBot?.name ?? ''}" is not a member of group "${room.name}".`)
    }
    if (!targetBot || !(room.members ?? []).includes(targetBot.id)) {
      throw new BotError('forbidden', `Target Bot "${targetBot?.name ?? ''}" is not a member of group "${room.name}".`)
    }
    if (callerBot.id === targetBot.id) {
      throw new BotError('invalid', 'Cannot delegate to yourself inside a group.')
    }
    if (waitsOnMember(coordDb(), room.id, callerBot.id, targetBot.id, { callerWorkId: parentWorkId })) {
      throw new BotError(
        'conflict',
        `${targetBot.name} is already waiting on your work in "${room.name}". Use omnimux_bot_ask_back or reply with your result.`,
      )
    }

    const cleanText = trimString(text)
    if (!cleanText) throw new BotError('invalid', 'Delegation text is required.')

    const callerIsCurrent = memberStopGuard(room.id, callerBot.id)
    const targetIsCurrent = memberStopGuard(room.id, targetBot.id)
    const canCall = () => callerIsCurrent() && targetIsCurrent()
    if (!canCall()) throw new BotError('stale', 'The group or member is stopping.')
    const targetSessionId = await ensureMemberSession(room, targetBot, { callerBotId: callerBot.id })
    let childWorkId
    const callId = `gcall-${randomUUID()}`
    const route = roomCall([targetBot.id], { expectsResult: true, follows, callId, parentWorkId })
    const row = await mutateRoom(room.id, target => {
      if (!canCall() || target.sessionId !== room.sessionId || target.sessions?.[targetBot.id] !== targetSessionId ||
          !target.members.includes(callerBot.id) || !target.members.includes(targetBot.id) || target.stoppedAt) {
        throw new BotError('stale', 'The group changed before delegation.')
      }
      return appendRoomRow(target, {
        from: callerBot.id, fromName: callerBot.name, to: [targetBot.id], text: cleanText, route, callId,
      })
    })
    if (!row) throw new BotError('not-found', 'Group no longer exists.')
    if (!canCall()) throw new BotError('stale', 'The group or member stopped before delegation.')

    // Persist the intent before creating any required dependency. A failed
    // write or registration must never leave a child the caller waits on.
    if (writableCoordDb()) {
      const db = coordDb()
      childWorkId = db.transaction(() => {
        const { work } = db.createWork({
          botId: targetBot.id, kind: 'room_work', originKind: 'group', roomId: room.id,
          logicalAddress: roomMemberAddress(room.id, targetBot.id),
          parentWorkId, status: 'idle', sessionId: targetSessionId, workspaceDir: room.workDir || undefined,
          title: `${room.name}: ${callerBot.name} -> ${targetBot.name}`,
          meta: { callId, callerBotId: callerBot.id, routeKind: 'call', follows, callSeq: row.seq, relay: room.sessionId },
        })
        if (parentWorkId) {
          db.createCall({
            callId, parentWorkId, childWorkId: work.workId, callerBotId: callerBot.id,
            calleeBotId: targetBot.id, visibleScope: 'room', roomId: room.id,
            initialMessage: { text: cleanText }, meta: follows ? { follows } : undefined,
          })
        }
        roomReports()?.expandScopedReports?.(room.id, callerBot.id, [targetBot])
        return work.workId
      })
    }

    const turnResult = await runMemberTurn({
      roomId: room.id,
      botId: targetBot.id,
      triggerText: cleanText,
      senderLabel: callerBot.name,
      callerName: callerBot.name,
      routeKind: 'call',
      callId,
      parentWorkId,
      askedBy: callerBot.id,
      workId: childWorkId,
      waitGraceMs: graceMs,
    })

    if (turnResult.yielded) {
      return {
        accepted: true,
        status: 'working',
        roomId: room.id,
        callId,
        workId: childWorkId,
        targetBotId: targetBot.id,
        targetName: targetBot.name,
        message: `${targetBot.name} has a pending call ${callId} in group "${room.name}" (yielded after ${graceMs}ms).`,
      }
    }

    if (parentWorkId && callId && writableCoordDb()) {
      const msg = coordDb().listInbox(parentWorkId, { unreadOnly: true, includeNotes: false })
        .find(m => m.kind === 'result' && m.callId === callId)
      if (msg) {
        try { coordDb().ackInboxSeq(parentWorkId, msg.seq) } catch {}
      }
    }

    return {
      accepted: true,
      status: turnResult.status ?? 'done',
      roomId: room.id,
      callId,
      workId: childWorkId,
      targetBotId: targetBot.id,
      targetName: targetBot.name,
      reply: turnResult.text ?? '',
      passed: Boolean(turnResult.passed),
    }
  }

  // Include intents durable in the ledger but not yet checkpointed in SQLite.
  // The post-commit recovery callbacks must see the stop before they can run.
  async function stopPendingInvitations(roomId, botIds, reason) {
    if (!ledger || !writableCoordDb()) return
    await mutateRoom(roomId, async target => {
      const behind = ledger.lastSeq(groupBook(roomId)) > (target.seq ?? 0)
      if (behind) await reconcileLedger(target)
      const db = coordDb()
      for (const work of db.listWorks({ roomId, kind: 'room_work', status: 'idle', limit: -1 })) {
        if (work.meta?.postKey && botIds.includes(work.botId)) db.stopWork(work.workId, { reason, by: 'user' })
      }
      if (!behind) return { __skipSave: true }
    })
  }

  function stopGroupWorks(roomId, botIds, reason, by, workId) {
    if (!writableCoordDb()) return
    const db = coordDb()
    const works = workId
      ? [db.getWork(workId)]
      : db.listWorks({ roomId, kind: 'room_work', activeOnly: true, limit: -1 })
    for (const work of works) {
      if (work?.kind !== 'room_work' || work.originKind !== 'group' || work.roomId !== roomId || !botIds.includes(work.botId) ||
          TERMINAL_STATUSES.has(work.status)) continue
      const result = db.stopWork(work.workId, { reason, by })
      for (const id of result.wokenParents) {
        const parent = db.getWork(id)
        if (parent?.originKind === 'group') void scheduleGroupParentWake(id)
        else void scheduler?.kickScheduler?.({ workId: id })?.catch(error => warn('Could not wake the caller of stopped group work', error))
      }
    }
  }

  async function stopMemberExecution(roomId, botId, reason, by) {
    const key = `${roomId}:${botId}`
    const active = activeSpeakers.get(key)
    let settlement
    if (active) {
      active.abortController?.abort?.()
      sessionWaiters.delete(active.sessionId)
      if (active.settle) {
        settlement = active.settle({ status: 'stopped', error: reason, stoppedByRequest: true })
      } else {
        activeSpeakers.delete(key)
      }
    }
    // A rejected ledger write must not leave an already delivered turn running.
    const stopWorks = async () => stopGroupWorks(roomId, [botId], reason, by)

    const current = findRoom(getState(), roomId)?.sessions?.[botId]
    const sessions = new Set([active?.sessionId, current].filter(Boolean))
    const cancel = async sessionId => {
      approvals?.cancelApprovalsForSession?.(sessionId)
      const agent = ctx.agents?.get?.(sessionId)
      if (typeof agent?.cancel === 'function') {
        await agent.cancel({ kind: 'hook', reason }, { keepInbox: false })
      } else {
        await cancelNativeSession(ctx, sessionId)
      }
    }
    const results = await Promise.allSettled([settlement, stopWorks(), ...Array.from(sessions, cancel)])
    const failures = results.filter(result => result.status === 'rejected').map(result => result.reason)
    if (failures.length) throw new AggregateError(failures, 'Could not cancel the group member session.')
  }

  async function stopMembers(roomId, botIds, reason, { by = 'user', all = false } = {}) {
    const failures = []
    try {
      await stopPendingInvitations(roomId, botIds, reason)
    } catch (error) {
      failures.push(error)
    }
    if (all) {
      try {
        roomReports()?.stopRoomReports?.(roomId)
      } catch (error) {
        failures.push(error)
      }
    }
    const results = await Promise.allSettled(botIds.map(botId => stopMemberExecution(roomId, botId, reason, by)))
    for (const result of results) {
      if (result.status === 'rejected') failures.push(result.reason)
    }
    return failures
  }

  function assertStopped(failures) {
    if (failures.length) {
      throw new BotError('unavailable', 'Some group work could not be stopped. Try stopping the group again.', {
        cause: new AggregateError(failures),
      })
    }
  }

  async function stopRoomMember(roomRef, botRef, { reason = 'Stopped by user', quiet = false } = {}) {
    const stateObj = getState()
    const room = pickRoom(roomRef, stateObj)
    if (!room) throw new BotError('not-found', `Group "${String(roomRef ?? '')}" does not exist.`)
    const bot = resolveMemberBot(stateObj, botRef)
    if (!bot || !room.members.includes(bot.id)) throw new BotError('not-found', `Bot "${String(botRef ?? '')}" is not a group member.`)

    return withStoppingMembers(room.id, [bot.id], async () => {
      const failures = await stopMembers(room.id, [bot.id], reason)
      if (!quiet) {
        if (!failures.length) {
          await mutateRoom(room.id, (target) => appendRoomRow(target, {
            from: 'system',
            fromName: 'System',
            text: `${bot.name} stopped (${reason}).`,
            route: roomVisible(),
          }))
        }
        await groupGoals()?.goalTaskReset?.(room.id, bot.id, reason)?.catch?.(() => {})
        await groupTasks()?.blockTasks?.(room.id, bot.id, { cause: 'stopped' })?.catch?.(() => {})
        onStateChanged()
        if (!failures.length) emitRoomEvent({ type: 'room-stopped', roomId: room.id, botId: bot.id, reason })
        void roomReports()?.settleRoomReports?.(room.id)?.catch?.(err => warn('omnimux-bots: settling room reports failed', err))
      }
      assertStopped(failures)
      return { stopped: true, roomId: room.id, botId: bot.id }
    })
  }

  async function stopRoomWork(roomRef, { reason = 'Stopped all group work', quiet = false } = {}) {
    const stateObj = getState()
    const room = pickRoom(roomRef, stateObj)
    if (!room) throw new BotError('not-found', `Group "${String(roomRef ?? '')}" does not exist.`)

    return withStoppingMembers(room.id, room.members, async () => {
      const now = Date.now()
      const failures = await stopMembers(room.id, room.members, reason, { all: true })
      await mutateRoom(room.id, async target => {
        target.stoppedAt = now
        if (!quiet && !failures.length) {
          await appendRoomRow(target, {
            from: 'system',
            fromName: 'System',
            text: `Group work stopped (${reason}).`,
            route: roomVisible(),
          })
        }
      })
      await groupGoals()?.goalUserStopped?.(room.id)?.catch?.(() => {})
      await groupTasks()?.blockTasks?.(room.id, undefined, { cause: 'stopped' })?.catch?.(() => {})
      if (!quiet) {
        onStateChanged()
        if (!failures.length) emitRoomEvent({ type: 'room-stopped', roomId: room.id, all: true, reason })
        void roomReports()?.settleRoomReports?.(room.id)?.catch?.(err => warn('omnimux-bots: settling room reports failed', err))
      }
      assertStopped(failures)
      return { stopped: true, roomId: room.id }
    }, { all: true })
  }

  async function stopOtherRoomWork(roomRef, keepBotId, { reason = 'Goal stopped' } = {}) {
    const stateObj = getState()
    const room = pickRoom(roomRef, stateObj)
    if (!room) return { stopped: false }
    const others = (room.members ?? []).filter(id => id !== keepBotId)
    return withStoppingMembers(room.id, others, async () => {
      const failures = await stopMembers(room.id, others, reason, { by: keepBotId })
      for (const otherId of others) {
        await groupTasks()?.blockTasks?.(room.id, otherId, { cause: 'stopped' })?.catch?.(() => {})
      }
      onStateChanged()
      if (!failures.length) emitRoomEvent({ type: 'room-stopped', roomId: room.id, keepBotId, reason })
      assertStopped(failures)
      return { stopped: true, roomId: room.id, keepBotId }
    })
  }

  async function triggerGoalTurn(roomId, kindOrOpts, promptArg) {
    const stateObj = getState()
    const room = findRoom(stateObj, roomId)
    if (!room) return null
    const opts = typeof kindOrOpts === 'object' && kindOrOpts !== null ? kindOrOpts : {}
    const targetBotId = opts.botId || room.admin || room.members?.[0]
    if (!targetBotId) return null
    const prompt = opts.prompt ?? promptArg ?? 'Review the current group goal state and take the next step.'
    return runMemberTurn({
      roomId: room.id,
      botId: targetBotId,
      triggerText: prompt,
      senderLabel: 'Goal Coordinator',
      routeKind: 'goal',
    })
  }

  async function onBotDeleted(deletedBotId, touchedRoomIds = []) {
    for (const roomId of touchedRoomIds) {
      const key = `${roomId}:${deletedBotId}`
      const active = activeSpeakers.get(key)
      if (active) {
        active.abortController?.abort?.()
        activeSpeakers.delete(key)
      }
      await groupGoals()?.goalMemberRemoved?.(roomId, deletedBotId)?.catch?.(() => {})
      await groupTasks()?.cancelMemberTasks?.(roomId, deletedBotId, 'Bot deleted')?.catch?.(() => {})
    }
    if (writableCoordDb()) {
      const activeWorks = coordDb().listWorks({ botId: deletedBotId, kind: 'room_work', activeOnly: true })
        .filter(w => w.originKind === 'group')
      for (const work of activeWorks) {
        try {
          coordDb().stopWork(work.workId, { reason: 'Bot deleted', by: 'system' })
        } catch { /* ignore */ }
      }
    }
    const touchedRooms = touchedRoomIds.map(id => findRoom(getState(), id)).filter(Boolean)
    await roomReports()?.forgetBotRoomReports?.(deletedBotId, touchedRooms)
    for (const roomId of touchedRoomIds) {
      await roomReports()?.settleRoomReports?.(roomId)
    }
  }

  function canDispatch(work, room) {
    return work && ['idle', 'running', 'queued', 'waiting'].includes(work.status) &&
      room?.members?.includes(work.botId) && !room.stoppedAt && !botOf(work.botId)?.private &&
      !isMemberStopping(room.id, work.botId) &&
      (!work.meta?.relay || work.meta.relay === room.sessionId)
  }

  function suspendDelivery(id) {
    if (!writableCoordDb()) return
    coordDb().pauseWork(id, { status: 'needs_verification', reason: 'room_delivery_unknown' })
    onStateChanged()
  }

  async function queueInvitation(input, claimedInvitation = false) {
    try {
      return await runMemberTurn({ ...input, claimedInvitation, waitGraceMs: 0 })
    } catch (error) {
      suspendDelivery(input.workId)
      warn('Group invitation requires verification', error)
    }
  }

  function restoreOpeningPost(room, row) {
    for (const id of row.route.to) {
      const work = coordDb().getWork(invitationId(row.postKey, id))
      if (work?.status === 'idle') restoreInvitation(room, work, row)
    }
  }

  function restoreInvitation(room, work, row) {
    const run = () => queueInvitation({
      roomId: room.id, botId: work.botId, workId: work.workId, restoreRow: row,
    })
    const pending = row.route.ordered ? enqueueRoomWork(room.id, run) : run()
    void pending.catch(error => {
      suspendDelivery(work.workId)
      warn('Group invitation could not be restored', error)
    })
  }

  async function recoverWork(work, manual = false, isCurrent = memberStopGuard(work.roomId, work.botId)) {
    const db = coordDb()
    const { workId, roomId, botId, activeDeliveryKey, sessionId } = work
    const isCurrentDelivery = () => {
      if (!isCurrent()) return false
      const latest = db.getWork(workId)
      return latest?.status === work.status && latest.activeDeliveryKey === activeDeliveryKey && latest.sessionId === sessionId
    }
    if (!isCurrentDelivery()) return
    const room = findRoom(getState(), roomId)
    if (!room || !room.members.includes(botId) || !botOf(botId) || botOf(botId).private || room.stoppedAt ||
        (work.meta?.relay && work.meta.relay !== room.sessionId) ||
        (sessionId && room.sessions?.[botId] !== sessionId)) {
      db.stopWork(workId, { reason: 'Original group or recipient is no longer available' })
      return
    }
    const required = db.listWaits({ workId, status: 'open' }).some(w => w.required)
    if (!activeDeliveryKey) {
      if (failUnsentCall(work)) return
      if (required) {
        db.parkWaiting(workId)
        return
      }
      if (db.listInbox(workId, { unreadOnly: true, includeNotes: false }).some(m => ['answer', 'result'].includes(m.kind))) {
        return 'synthesize'
      }
      if (work.meta?.postKey && !work.apiMeta?.attempted) {
        const row = ledger.findByPostKey(groupBook(roomId), work.meta.postKey)
        if (!manual && work.status === 'idle' && row?.openingPost && row.route?.to?.includes(botId)) return row
        if (manual && row?.seq <= room.seq) {
          const input = await awaitRecovery(roomId + ':' + botId, signal => recoverInvitation(ctx, room, work, row, signal))
          if (!input || !isCurrentDelivery()) return
          db.transaction(() => {
            db.resumeWork(workId, { resumeChain: false, resetProgress: false })
            if (!db.claimReady({ workId, owner: 'groups:verify' })) throw new BotError('conflict', 'Invitation is no longer pending.')
          })
          void queueInvitation(input, true)
          return
        }
      }
      return suspendDelivery(workId)
    }
    const proof = await readTurn(roomId + ':' + botId, sessionId, activeDeliveryKey, isCurrentDelivery)
    if (!isCurrentDelivery()) return
    // An open wait proves a dependency, not that the parent turn finished.
    // Parking it would erase the only key capable of verifying that turn.
    if (!proof || isSpeakingInRoom(botId, roomId)) return suspendDelivery(workId)
    if (manual) {
      const resumed = db.resumeWork(workId, { resumeChain: false, resetProgress: false })
      if (resumed.work.status === 'queued') db.claimReady({ workId, owner: 'groups:verify' })
    }
    await runMemberTurn({
      roomId, botId, workId, recovery: work, callId: work.meta?.callId,
      askedBy: work.meta?.askedBy ?? work.meta?.callerBotId, routeKind: work.meta?.routeKind,
    })
  }

  async function recheckRoomWork(work) {
    assertWritable(scheduler?.isReadOnly)
    if (work?.originKind !== 'group' || work.pauseReason !== 'room_delivery_unknown') {
      throw new BotError('conflict', 'This group delivery is no longer pending verification.')
    }
    const isCurrent = memberStopGuard(work.roomId, work.botId)
    try {
      const recovered = await recoverWork(work, true, isCurrent)
      if (recovered === 'synthesize' && isCurrent()) {
        const db = coordDb()
        const current = db.getWork(work.workId)
        if (current.status === 'needs_verification' && !current.activeDeliveryKey &&
            current.pauseReason === 'room_delivery_unknown') {
          db.resumeWork(work.workId, { resumeChain: false, resetProgress: false })
          void scheduleGroupParentWake(work.workId).catch(error => {
            suspendDelivery(work.workId)
            warn('Could not resume group result delivery', error)
          })
        }
      }
    } catch (error) {
      warn('Group delivery evidence unavailable', error)
      if (isCurrent()) suspendDelivery(work.workId)
    }
    const current = coordDb().getWork(work.workId)
    if (!isCurrent() || current.status === 'stopped') {
      return { resumed: false, work: current, resumedWorkIds: [], queuedWorkIds: [] }
    }
    if (current.status === 'needs_verification') {
      throw new BotError('unknown-delivery', 'The original group delivery still cannot be verified.')
    }
    onStateChanged()
    return { resumed: true, work: current, resumedWorkIds: [work.workId], queuedWorkIds: [] }
  }

  async function adoptRoomWorks() {
    if (!writableCoordDb()) return
    const db = coordDb()
    const blocked = new Set()
    for (const room of Object.values(getState().rooms ?? {})) {
      try {
        await mutateRoom(room.id, async target => {
          const before = target.seq
          const previous = target.log
          await reconcileLedger(target)
          if (target.seq === before && JSON.stringify(previous) === JSON.stringify(target.log)) return { __skipSave: true }
        })
      } catch (error) {
        blocked.add(room.id)
        warn('Group history could not be reconciled', error)
      }
    }
    const works = db.listWorks({ kind: 'room_work', activeOnly: true, limit: -1 })
      .filter(w => w.originKind === 'group' && (['running', 'queued', 'waiting', 'idle'].includes(w.status) ||
        (w.pauseReason === 'room_delivery_unknown' && w.activeDeliveryKey)))
      .sort((a, b) => (a.meta?.postSeq ?? 0) - (b.meta?.postSeq ?? 0))
    const invitations = new Map()
    // Ledger repair stays serialized. After it commits, independent room
    // probes share one startup budget and each room keeps its post order.
    startupDeadline = performance.now() + 3 * recoveryTimeoutMs
    await Promise.all(works.map(candidate => roomProbes(candidate.roomId, async () => {
      const work = db.getWork(candidate.workId)
      if (!work || TERMINAL_STATUSES.has(work.status)) return
      try {
        if (blocked.has(work.roomId)) {
          suspendDelivery(work.workId)
          return
        }
        const recovered = await recoverWork(work, work.pauseReason === 'room_delivery_unknown')
        if (recovered?.openingPost) invitations.set(recovered.postKey, recovered)
        if (recovered === 'synthesize') startupWakes.add(work.workId)
      } catch (error) {
        warn('Interrupted group work requires verification', error)
        suspendDelivery(work.workId)
      }
    })))
    startupDeadline = undefined
    adopting = false
    for (const id of startupWakes) void scheduleGroupParentWake(id)
    startupWakes.clear()
    for (const row of invitations.values()) {
      restoreOpeningPost(findRoom(getState(), row.roomId), row)
    }
    for (const roomId of new Set(works.map(w => w.roomId))) {
      if (hasActiveRoomCalls(roomId) || hasActiveRoomTurns(roomId)) continue
      if (db.listWorks({ roomId, status: 'needs_verification', kind: 'room_work' }).length) {
        await groupGoals()?.markGoalIdleOnStartup?.(roomId)
        await groupTasks()?.blockTasks?.(roomId, undefined, { cause: 'restarted' })
      }
    }
  }

  function hasActiveRoomTurns(roomId, reportId) {
    for (const turn of activeSpeakers.values()) {
      if (turn.roomId === roomId && (!reportId || !turn.reportId || turn.reportId === reportId)) return true
    }
    return false
  }

  function hasActiveRoomCalls(roomId, { memberIds, ignoreTaskId, ignoreBotId, reportId } = {}) {
    if (!hasCoordDb()) return false
    const works = coordDb().listWorks({ kind: 'room_work', roomId, activeOnly: true })
    const ignoredBotIdle = ignoreTaskId !== undefined && ignoreBotId !== undefined && !isSpeakingInRoom(ignoreBotId, roomId)
    return works.some((w) => {
      if (w.originKind !== 'group') return false
      if (w.status === 'paused' || w.status === 'needs_verification' || w.status === 'stopping') return false
      if (Array.isArray(memberIds) && !memberIds.includes(w.botId)) return false
      if (ignoredBotIdle && w.botId === ignoreBotId) return false
      if (reportId && w.meta?.postKey) {
        const opening = ledger.findByPostKey(groupBook(roomId), w.meta.postKey)
        if (opening?.reportId && opening.reportId !== reportId) return false
      }
      return true
    })
  }

  function activeInRoom(roomOrId, botId, _ignoreTaskId) {
    if (botId === undefined) {
      const rid = typeof roomOrId === 'string' ? roomOrId : roomOrId?.id
      return new Set(listActiveRoomSpeakers(rid).map(s => s.botId))
    }
    const room = typeof roomOrId === 'string' ? findRoom(getState(), roomOrId) : roomOrId
    if (!room || !(room.members ?? []).includes(botId)) return false
    return isSpeakingInRoom(botId, room.id)
  }

  function roomRowsView() {
    const stateObj = getState()
    return Object.values(stateObj.rooms ?? {}).map(room => {
      const bookRows = ledger?.records?.(groupBook(room.id))
      const rows = Array.isArray(bookRows) && bookRows.length > 0 ? bookRows : (room.log ?? [])
      const last = rows.at(-1) ?? null
      return {
        id: room.id,
        name: room.name,
        avatar: room.avatar ?? null,
        sectionId: room.sectionId ?? null,
        admin: room.admin ?? null,
        mode: room.mode ?? 'admin',
        memberCount: (room.members ?? []).length,
        members: [...(room.members ?? [])],
        seq: room.seq ?? 0,
        lastRow: last,
        activeSpeakers: listActiveRoomSpeakers(room.id),
        goalStatus: room.goal?.status ?? null,
        createdAt: room.createdAt ?? null,
      }
    })
  }

  function resolveToolCaller(agent) {
    const id = agent?.id ?? agent?.session?.id ?? agent?.sessionId
    if (!id) return undefined
    const owner = ownerOf?.(id)
    if (!owner || owner.blocked || !owner.bot) return undefined
    const live = ctx.agents?.get?.(id)
    if (live && live !== agent) return undefined
    return { sessionId: id, owner, bot: owner.bot }
  }

  const allRooms = () => Object.values(getState()?.rooms ?? {}).filter(Boolean)
  const visibleRoomsFor = botId => allRooms().filter(r => isMain?.(botId) || (r.members ?? []).includes(botId))

  function requireCallerScope(context) {
    const caller = resolveToolCaller(context?.agent)
    if (!caller) {
      throw new BotError('forbidden', 'Only a Bot session can call group tools.')
    }
    return { sid: caller.sessionId, owner: caller.owner, bot: caller.bot }
  }

  function assertMainBot(owner, action) {
    if (!isMain?.(owner?.bot?.id)) {
      throw new BotError('forbidden', `Only a Main Bot can ${action}.`)
    }
  }

  function assertGroupManager(owner, room, action) {
    const isMainBot = Boolean(isMain?.(owner?.bot?.id))
    const isAdmin = room.admin === owner.bot.id && owner.groupMember && owner.room?.id === room.id
    if (!isMainBot && !isAdmin) {
      throw new BotError('forbidden', `Only a Main Bot or group admin can ${action}.`)
    }
  }

  function assertGroupReader(owner, room) {
    if (isMain?.(owner?.bot?.id)) return
    if ((room.members ?? []).includes(owner.bot.id)) return
    throw new BotError('forbidden', `Bot "${owner.bot.name}" is not a member of group "${room.name}".`)
  }

  const groupCreateTool = defineTool({
    name: 'omnimux_bot_group_create',
    description: 'Create a new multi-Bot group chat room with 2 to 12 non-private members, admin, reply mode, notice, and workspace dirs.',
    parameters: {
      name: { type: 'string', description: 'Optional unique group name; auto-generated from members if omitted.' },
      members: { type: 'array', required: true, items: { type: 'string' }, description: '2-12 Bot names or IDs.' },
      admin: { type: 'string', description: 'Optional admin Bot name or ID within members.' },
      reply_mode: { type: 'string', enum: ['admin', 'everyone'], description: 'Default responder mode.' },
      notice: { type: 'string', description: 'Optional pinned group notice (max 2000 chars).' },
      work_dir: { type: 'string', description: 'Optional shared working directory.' },
      extra_dirs: { type: 'array', items: { type: 'string' }, description: 'Up to 8 extra readable/writable directories.' },
      section: { type: 'string', description: 'Optional sidebar section name or ID.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, context) {
      const { owner } = requireCallerScope(context)
      assertMainBot(owner, 'create groups')
      if (args?.permission !== undefined) {
        throw new BotError('forbidden', 'Only the user can change Bot permission settings.')
      }
      const room = await createGroup(args, { exec: { ...context, name: 'omnimux_bot_group_create' }, actor: 'bot' })
      return JSON.stringify({
        ok: true,
        id: room.id,
        name: room.name,
        members: room.members,
        admin: room.admin,
        mode: room.mode,
      })
    },
  })

  const groupUpdateTool = defineTool({
    name: 'omnimux_bot_group_update',
    description: 'Modify an existing group room name, members, admin, reply mode, notice, or workspace settings.',
    parameters: {
      group: { type: 'string', required: true, description: 'Group ID or name.' },
      name: { type: 'string', description: 'New unique group name.' },
      members: { type: 'array', items: { type: 'string' }, description: 'Full replacement 2-12 member list.' },
      add_members: { type: 'array', items: { type: 'string' }, description: 'Bot names or IDs to add.' },
      remove_members: { type: 'array', items: { type: 'string' }, description: 'Bot names or IDs to remove.' },
      admin: { type: 'string', description: 'New admin Bot, or "none" to clear.' },
      reply_mode: { type: 'string', enum: ['admin', 'everyone'], description: 'Responder mode.' },
      notice: { type: 'string', description: 'Pinned notice (max 2000 chars).' },
      work_dir: { type: 'string', description: 'Working dir (Main Bot only).' },
      extra_dirs: { type: 'array', items: { type: 'string' }, description: 'Extra dirs (Main Bot only).' },
      section: { type: 'string', description: 'Sidebar section (Main Bot only).' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, context) {
      const { owner } = requireCallerScope(context)
      const room = pickRoom(args?.group, getState())
      if (!room) throw new BotError('not-found', `Group "${String(args?.group ?? '')}" does not exist.`)
      assertGroupManager(owner, room, 'update this group')
      if (args?.permission !== undefined) {
        throw new BotError('forbidden', 'Only the user can change Bot permission settings.')
      }
      const touchesHostConfig = args?.work_dir !== undefined || args?.extra_dirs !== undefined || args?.section !== undefined
      if (touchesHostConfig && !isMain?.(owner?.bot?.id)) {
        throw new BotError('forbidden', 'Only a Main Bot can change group work_dir, extra_dirs, or section.')
      }
      const updated = await updateGroup(room.id, args, { exec: { ...context, name: 'omnimux_bot_group_update' }, actor: 'bot' })
      return JSON.stringify({
        ok: true,
        id: updated.id,
        name: updated.name,
        members: updated.members,
        admin: updated.admin,
        mode: updated.mode,
      })
    },
  })

  const groupDeleteTool = defineTool({
    name: 'omnimux_bot_group_delete',
    description: 'Permanently remove a group chat room and discard its ledger history. Requires confirm: true.',
    parameters: {
      group: { type: 'string', required: true, description: 'Group ID or name to delete.' },
      confirm: { type: 'boolean', required: true, description: 'Must be true to confirm permanent deletion.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, context) {
      const { owner } = requireCallerScope(context)
      assertMainBot(owner, 'delete groups')
      if (args?.confirm !== true) {
        return JSON.stringify({
          ok: false,
          error: 'confirmation-required',
          message: 'Deleting a group permanently removes its ledger and stops active turns. Pass confirm: true to proceed.',
        })
      }
      const room = pickRoom(args?.group, getState())
      if (!room) throw new BotError('not-found', `Group "${String(args?.group ?? '')}" does not exist.`)
      if (hasActiveRoomTurns(room.id) || hasActiveRoomCalls(room.id)) {
        throw new BotError('busy', `Group "${room.name}" is in the middle of a round. Delete it after the round ends.`)
      }
      const res = await deleteGroup(room.id)
      return JSON.stringify({ ok: true, ...res })
    },
  })

  const groupPostTool = defineTool({
    name: 'omnimux_bot_group_post',
    description: 'Post a message into a group chat as a request, kickoff invite, or passive visible notice, optionally requesting a completion report.',
    parameters: {
      group: { type: 'string', required: true, description: 'Target group ID or name.' },
      text: { type: 'string', required: true, description: 'Message content to post.' },
      to: { type: 'array', items: { type: 'string' }, description: 'Optional target member names or IDs to invite.' },
      intent: { type: 'string', enum: ['request', 'notice', 'chat'], description: 'Delivery intent.' },
      report_back: { type: 'boolean', description: 'Await room settlement report when intent is request.' },
      request_id: { type: 'string', description: 'Reuse this ID (up to 200 characters) only to retry the same post.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, context) {
      const { sid, owner, bot } = requireCallerScope(context)
      if (bot.private === true) {
        throw new BotError('forbidden', 'Private Bots cannot post to group chats.')
      }
      const room = pickRoom(args?.group, getState())
      if (!room) throw new BotError('not-found', `Group "${String(args?.group ?? '')}" does not exist.`)
      assertGroupReader(owner, room)
      if (owner.groupMember && owner.room?.id === room.id && isSpeakingInRoom(bot.id, room.id)) {
        throw new BotError('forbidden', 'You cannot call omnimux_bot_group_post during your own speaking turn in this group; reply directly instead.')
      }
      const intent = args?.intent ?? 'request'
      if (intent === 'notice' && args?.report_back === true) {
        throw new BotError('invalid', 'report_back cannot be enabled when intent is notice.')
      }
      const callerInfo = await privacy?.callerOf?.(context)
      const activeWork = callerInfo?.work ?? (hasCoordDb() ? coordDb().getWorkBySessionId(sid) : undefined)
      if (activeWork?.privacyScoped === true && !privacy?.isOutboundApproved?.(context)) {
        throw new BotError('forbidden', 'Posting to a group chat from a privacy-scoped work requires user approval.')
      }
      const res = await postUserMessage({
        roomId: room.id,
        text: args?.text,
        authorName: bot.name,
        fromBotId: bot.id,
        requestId: args.request_id,
        intent,
        to: args?.to,
        report_back: Boolean(args?.report_back),
        callerWorkId: activeWork?.workId,
        fromSessionId: sid,
      })
      return JSON.stringify(res)
    },
  })

  const groupReadTool = defineTool({
    name: 'omnimux_bot_group_read',
    description: 'Inspect or search recent transcript rows in a group chat by sequence cursor or search query.',
    parameters: {
      group: { type: 'string', required: true, description: 'Group ID or name.' },
      seq: { type: 'integer', description: 'Center output around this message sequence number.' },
      before_seq: { type: 'integer', description: 'Read older messages strictly before this sequence number.' },
      query: { type: 'string', description: 'Keyword query across the group ledger.' },
      limit: { type: 'integer', description: 'Maximum rows to return (default 40).' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, context) {
      const { owner } = requireCallerScope(context)
      const room = pickRoom(args?.group, getState())
      if (!room) throw new BotError('not-found', `Group "${String(args?.group ?? '')}" does not exist.`)
      assertGroupReader(owner, room)
      const result = readRoomHistory(room.id, {
        seq: args?.seq,
        beforeSeq: args?.before_seq,
        limit: args?.limit,
        query: args?.query,
      })
      return JSON.stringify(result)
    },
  })

  const toolEntries = [
    {
      def: groupCreateTool,
      when: ({ agent }) => {
        const caller = resolveToolCaller(agent)
        return Boolean(caller && isMain?.(caller.bot.id))
      },
    },
    {
      def: groupUpdateTool,
      when: ({ agent }) => {
        const caller = resolveToolCaller(agent)
        if (!caller) return false
        if (isMain?.(caller.bot.id)) return allRooms().length > 0
        return Boolean(caller.owner.groupMember && caller.owner.room && caller.owner.room.admin === caller.bot.id)
      },
    },
    {
      def: groupDeleteTool,
      when: ({ agent }) => {
        const caller = resolveToolCaller(agent)
        return Boolean(caller && isMain?.(caller.bot.id) && allRooms().length > 0)
      },
    },
    {
      def: groupPostTool,
      when: ({ agent }) => {
        const caller = resolveToolCaller(agent)
        return Boolean(caller && visibleRoomsFor(caller.bot.id).length > 0)
      },
    },
    {
      def: groupReadTool,
      when: ({ agent }) => {
        const caller = resolveToolCaller(agent)
        return Boolean(caller && visibleRoomsFor(caller.bot.id).length > 0)
      },
    },
  ]
  const tools = toolEntries.map(entry => entry.def)
  const disposers = []
  if (typeof ctx.tools?.register === 'function') {
    for (const entry of toolEntries) {
      const off = registerBotTool(ctx.tools, entry.def, entry.when)
      if (typeof off === 'function') disposers.push(off)
    }
  }

  return {
    pickRoom: (ref) => pickRoom(ref, getState()),
    appendRoomRow,
    logRoomRow,
    createGroup,
    updateGroup,
    deleteGroup,
    postUserMessage,
    readRelayReceipt,
    readRelayCoverage,
    discardRelayContexts,
    readRoomHistory,
    ensureMemberSession,
    ensureRoomSession,
    roomBySessionId,
    roomSessionForMemberSession,
    callInGroup,
    stopRoomMember,
    stopRoomWork,
    stopOtherRoomWork,
    triggerGoalTurn,
    wakeGroupParent: scheduleGroupParentWake,
    roomRowsView,
    isSpeakingInRoom,
    listActiveRoomSpeakers,
    hasActiveRoomTurns,
    hasActiveRoomCalls,
    activeInRoom,
    onBotDeleted,
    adoptRoomWorks,
    recheckRoomWork,
    tools,
    close() {
      disposed = true
      offTurnEvents()
      offClaim?.()
      offIdle?.()
      for (const active of activeSpeakers.values()) {
        active.abortController?.abort?.()
      }
      for (const pending of memberReads.values()) {
        for (const cancel of pending) cancel()
      }
      memberReads.clear()
      activeSpeakers.clear()
      sessionWaiters.clear()
      for (const off of disposers.splice(0)) {
        try { off() } catch { /* ignore */ }
      }
    },
  }
}
