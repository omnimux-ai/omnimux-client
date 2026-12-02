import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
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
import { BOTS_SOURCE_KIND, deliverPrompt, headOf, textOf } from './delivery.js'
import { checkDirectoryOverlap, cleanExtraDirs, cleanWorkDir } from './folders.js'
import { searchGroupBook } from './group-search.js'
import { canonicalDir } from './scheduler.js'
import { provisionSession } from './sessions.js'
import { BotError } from './state.js'

export const MIN_GROUP_MEMBERS = 2
export const MAX_GROUP_MEMBERS = 12
export const MAX_NOTICE_CHARS = 2000
export const MAX_ROOM_NAME_CHARS = 80
export const ROOM_LOG_CACHE_MAX = 200
export const ROOM_WORK_GRACE_MS = 15_000
const DEFAULT_READ_LIMIT = 40
const MAX_READ_LIMIT = 200
const PERMISSION_SET = new Set(['default', 'full', 'plan', 'review'])

export const groupBook = roomId => `group-${roomId}`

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
  scheduler,
  approvals,
  extraFolders,
  runtimeConfig,
  ledger,
  getTeamDir,
  getGroupTasks,
  getGroupGoals,
  getRoomReports,
  emitRoomEvent = () => {},
  onStateChanged = () => {},
  onRoomRowsChanged = () => {},
  graceMs = ROOM_WORK_GRACE_MS,
  warn = () => {},
} = {}) {
  const activeSpeakers = new Map() // `${roomId}:${botId}` -> state
  const roomQueues = new Map() // roomId -> Promise
  const sessionWaiters = new Map() // sessionId -> { roomId, botId, workId, callId, chunks, settle }
  let localLock = Promise.resolve()
  let disposed = false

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

  function validateMembers(memberRefs, stateObj) {
    if (!Array.isArray(memberRefs)) {
      throw new BotError('invalid', 'Group members must be an array of Bot ids or names.')
    }
    const ids = []
    const seen = new Set()
    for (const ref of memberRefs) {
      const bot = resolveMemberBot(stateObj, ref)
      if (!bot) {
        throw new BotError('not_found', `Bot "${String(ref ?? '')}" was not found.`)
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
    return ids
  }

  function validateReplyMode(mode) {
    const normalized = trimString(mode || 'admin')
    if (normalized !== 'admin' && normalized !== 'everyone') {
      throw new BotError('invalid', `reply_mode must be "admin" or "everyone" (got "${mode}").`)
    }
    return normalized
  }

  function validatePermission(permission) {
    if (permission === undefined || permission === null || permission === '') return 'default'
    const clean = trimString(permission)
    if (typeof runtimeConfig?.validatePermissionPreset === 'function' && ctx.get?.('permissionPresets')) {
      return runtimeConfig.validatePermissionPreset(clean, { actor: 'user' }) ?? 'default'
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

  async function resolveRoomWorkDirs(workDirInput, extraDirsInput) {
    const workDir = await cleanWorkDir(workDirInput)
    const extraDirs = await cleanExtraDirs(extraDirsInput)
    if (extraDirs.length > MAX_EXTRA_DIRS) {
      throw new BotError('invalid', `Group can attach at most ${MAX_EXTRA_DIRS} extra directories.`)
    }
    if (workDir && extraDirs.length > 0) {
      const overlap = await checkDirectoryOverlap(workDir, extraDirs)
      if (overlap) {
        throw new BotError('invalid', overlap)
      }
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

  function appendRoomRow(room, entry) {
    room.seq = (Number.isInteger(room.seq) ? room.seq : 0) + 1
    const row = {
      seq: room.seq,
      ts: entry.ts ?? Date.now(),
      roomId: room.id,
      ...entry,
    }
    if (!Array.isArray(room.log)) room.log = []
    room.log.push(row)
    if (room.log.length > ROOM_LOG_CACHE_MAX) {
      room.log.splice(0, room.log.length - ROOM_LOG_CACHE_MAX)
    }
    ledger?.append?.(groupBook(room.id), row)
    onRoomRowsChanged(room.id, row)
    emitRoomEvent({ type: 'room-row', roomId: room.id, row })
    return row
  }

  function readRoomHistory(roomId, { seq, beforeSeq, afterSeq, limit = DEFAULT_READ_LIMIT, query } = {}) {
    const stateObj = getState()
    const room = pickRoom(roomId, stateObj)
    if (!room) throw new BotError('not_found', `Group "${String(roomId ?? '')}" does not exist.`)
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

  async function ensureMemberSession(room, bot) {
    if (!room || !bot) throw new BotError('invalid', 'Room and Bot are required.')
    let sessionId = room.sessions?.[bot.id]
    if (!sessionId) {
      const minted = `bot-room-${randomUUID()}`
      sessionId = await mutateRoom(room.id, (target) => {
        if (!target.sessions || typeof target.sessions !== 'object') target.sessions = {}
        if (!target.segments || typeof target.segments !== 'object') target.segments = {}
        if (!target.sessions[bot.id]) {
          target.sessions[bot.id] = minted
          return minted
        }
        return { __skipSave: true, value: target.sessions[bot.id] }
      }, { sessionId: minted })
    }

    const latestRoom = findRoom(getState(), room.id) ?? room
    const workDir = latestRoom.workDir || bot.workDir || getTeamDir?.() || undefined
    await provisionSession(ctx, {
      sessionId,
      ...(workDir ? { cwd: workDir } : { workspaceId: bot.workspaceId }),
      title: `${latestRoom.name} (${bot.name})`,
      agentPreset: bot.agentPreset,
    })

    await runtimeConfig?.applyBotModel?.(bot, sessionId)
    await runtimeConfig?.applyBotAgentPreset?.(bot, sessionId)
    await runtimeConfig?.applyPermission?.(bot, sessionId, latestRoom)
    await extraFolders?.syncWritableRoots?.(sessionId, effectiveRootsForMember(latestRoom, bot))
    return sessionId
  }

  function buildMemberPrompt(room, bot, { triggerText, senderLabel, routeKind, callId, callerName } = {}) {
    const stateObj = getState()
    const lastSeen = Number.isInteger(room.seen?.[bot.id]) ? room.seen[bot.id] : 0
    const allRows = ledger?.records?.(groupBook(room.id))
    const rows = (Array.isArray(allRows) && allRows.length > 0 ? allRows : (room.log ?? []))
      .filter(r => (r.seq ?? 0) > lastSeen)
      .slice(-30)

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
        .map(r => `[#${r.seq} ${r.fromName ?? r.from ?? 'system'}${r.route?.kind ? ` (${r.route.kind})` : ''}]: ${r.text ?? ''}`)
        .join('\n')
      blocks.push(`<group_updates>\n${transcript}\n</group_updates>`)
    }

    if (routeKind === 'call') {
      blocks.push(
        `Delegation call ${callId ?? ''} from ${callerName ?? senderLabel ?? 'teammate'} in group "${room.name}":\n${triggerText ?? ''}\n`
        + 'Reply directly with your findings or result to settle this delegation.',
      )
    } else if (routeKind === 'goal') {
      blocks.push(triggerText ?? 'Continue advancing the group goal.')
    } else {
      blocks.push(
        `${senderLabel ?? 'User'} in group "${room.name}" invited you to respond:\n${triggerText ?? ''}\n`
        + 'If you have nothing to add, reply strictly with [PASS].',
      )
    }

    return {
      text: blocks.join('\n\n'),
      latestSeq: rows.length > 0 ? rows.at(-1).seq : (room.seq ?? lastSeen),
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
        if (kind === 'assistant/message' || kind === 'text') {
          const rawContent = event.data?.message?.content ?? event.data?.message ?? event.text ?? event.content
          const chunk = typeof rawContent === 'string' ? rawContent : textOf(rawContent)
          if (chunk) waiter.chunks.push(chunk)
        } else if (kind === 'turn/end' || kind === 'turn/error' || kind === 'turn/cancelled') {
          sessionWaiters.delete(sid)
          const reasonKind = event.data?.reason?.kind
          const status = kind === 'turn/cancelled' || reasonKind === 'aborted'
            ? 'stopped'
            : (kind === 'turn/error' || reasonKind === 'error' || reasonKind === 'blocked' ? 'failed' : 'done')
          await waiter.settle({
            status,
            text: waiter.chunks.join('') || (typeof event.text === 'string' ? event.text : ''),
            error: event.error ?? event.data?.reason?.error?.message,
          })
        }
      } catch (error) {
        warn(`groups turn listener error: ${error?.message ?? String(error)}`)
      }
    })
  }

  const offTurnEvents = registerTurnListener()

  async function runMemberTurn({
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
    waitGraceMs = graceMs,
  }) {
    if (disposed) return { status: 'stopped', text: '' }
    const stateObj = getState()
    const room = findRoom(stateObj, roomId)
    const bot = stateObj.bots?.[botId]
    if (!room || !bot || !(room.members ?? []).includes(botId)) {
      return { status: 'failed', text: '', error: 'Group or member not found.' }
    }

    const activeKey = `${roomId}:${botId}`
    const sessionId = await ensureMemberSession(room, bot)

    let workId = providedWorkId
    if (!workId && writableCoordDb()) {
      const created = coordDb().createWork({
        botId,
        kind: 'room_work',
        originKind: 'group',
        roomId,
        logicalAddress: roomMemberAddress(roomId, botId),
        parentWorkId,
        status: 'queued',
        sessionId,
        workspaceDir: room.workDir || undefined,
        title: `${room.name}: ${bot.name}`,
        meta: { callId, askedBy, routeKind },
      })
      workId = created.work.workId
    }

    const abortController = new AbortController()
    const deliveryKey = `room-turn-${roomId}-${botId}-${randomUUID()}`
    const latestRoomSnap = findRoom(getState(), roomId) ?? room
    const { text: promptText, latestSeq } = buildMemberPrompt(latestRoomSnap, bot, {
      triggerText,
      senderLabel,
      routeKind,
      callId,
      callerName,
    })

    await mutateRoom(roomId, (target) => {
      if (!target.seen || typeof target.seen !== 'object') target.seen = {}
      target.seen[botId] = Math.max(target.seen[botId] ?? 0, latestSeq ?? 0)
    })

    const turnState = {
      roomId,
      botId,
      sessionId,
      workId,
      callId,
      askedBy,
      startedAt: Date.now(),
      abortController,
      settled: false,
      yielded: false,
    }
    activeSpeakers.set(activeKey, turnState)
    emitRoomEvent({ type: 'room-speaker', roomId, botId, status: 'working', callId, workId })
    await groupGoals()?.goalTaskWorking?.(roomId, botId)?.catch?.(() => {})

    if (workId && writableCoordDb()) {
      try {
        coordDb().recordDirectDeliveryAttempt({
          workId,
          idempotencyKey: deliveryKey,
          sessionId,
          setRunning: true,
        })
      } catch (err) {
        warn(`recordDirectDeliveryAttempt failed for ${workId}: ${err?.message ?? String(err)}`)
      }
    }

    let settleTurnPromise
    const settledPromise = new Promise((resolve) => {
      settleTurnPromise = resolve
    })

    const finalizeTurn = async ({ status = 'done', text = '', error } = {}) => {
      if (turnState.settled) return
      turnState.settled = true
      activeSpeakers.delete(activeKey)
      sessionWaiters.delete(sessionId)

      const parsed = parseBotText(text)
      const currentRoom = findRoom(getState(), roomId)
      let loggedRow = null

      if (status === 'done' && !parsed.passed && parsed.text && currentRoom) {
        const route = classifyBotGroupSpeech({
          resultRef: undefined,
          activeCallId: callId,
          askedBy,
        })
        const mentions = parseMentions(parsed.text, (currentRoom.members ?? []).map(id => botOf?.(id)).filter(Boolean))
        loggedRow = await mutateRoom(roomId, (target) => appendRoomRow(target, {
          from: bot.id,
          fromName: bot.name,
          text: parsed.text,
          route,
          ...(callId ? { callId } : {}),
          ...(mentions.found.length ? { mentions: mentions.found.map(m => m.id) } : {}),
          ...(turnState.yielded ? { lateReply: true } : {}),
        }))
        await groupGoals()?.goalTaskReported?.(roomId, botId)?.catch?.(() => {})
      } else if (status === 'done' && parsed.passed && currentRoom) {
        loggedRow = await mutateRoom(roomId, (target) => appendRoomRow(target, {
          from: bot.id,
          fromName: bot.name,
          text: '[PASS]',
          passed: true,
          route: roomVisible(),
          ...(callId ? { callId } : {}),
        }))
      } else if (status === 'failed' && currentRoom && error) {
        loggedRow = await mutateRoom(roomId, (target) => appendRoomRow(target, {
          from: bot.id,
          fromName: bot.name,
          text: `[Error: ${String(error)}]`,
          error: String(error),
          route: roomVisible(),
          ...(callId ? { callId } : {}),
        }))
        await groupGoals()?.goalTaskReset?.(roomId, botId, String(error))?.catch?.(() => {})
      }

      if (workId && writableCoordDb()) {
        try {
          if (status === 'stopped') {
            coordDb().stopWork(workId, { reason: error || 'Stopped', by: 'user' })
          } else {
            const outcome = status === 'done' ? 'done' : 'failed'
            const settled = coordDb().settleWork({
              workId,
              outcome,
              summary: parsed.passed ? '[PASS]' : (parsed.text || error || status),
              force: true,
            })
            if (settled?.settled) {
              scheduler?.kickScheduler?.()
            }
          }
        } catch (err) {
          warn(`settleWork error for ${workId}: ${err?.message ?? String(err)}`)
        }
      }

      if (callId && turnState.yielded && currentRoom && !parsed.passed && parsed.text) {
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
        roomReports()?.recordRoundOnReports?.(refreshed, {
          worked: status === 'done' && !parsed.passed && Boolean(parsed.text),
          passed: parsed.passed ? [bot.id] : [],
          failed: status === 'failed' ? [bot.id] : [],
        })
      }
      await roomReports()?.settleRoomReports?.(roomId)
      settleTurnPromise({ status, text: parsed.text, passed: parsed.passed, row: loggedRow, workId, callId, error })
    }

    sessionWaiters.set(sessionId, {
      roomId,
      botId,
      workId,
      callId,
      chunks: [],
      settle: finalizeTurn,
    })

    Promise.resolve()
      .then(() => deliverPrompt(ctx, {
        sessionId,
        requestId: deliveryKey,
        text: promptText,
        mode: 'wait',
        source: { kind: BOTS_SOURCE_KIND, botId, roomId, callId },
        signal: abortController.signal,
      }))
      .then(async (res) => {
        if (turnState.settled) return
        if (res && res.deferred === true) return
        if (res && (typeof res.text === 'string' || res.status || res.ok !== undefined)) {
          const textOut = typeof res.text === 'string'
            ? res.text
            : (headOf(res) ?? sessionWaiters.get(sessionId)?.chunks?.join('') ?? '')
          const outcomeStatus = res.ok === false || res.error ? 'failed' : 'done'
          await finalizeTurn({ status: outcomeStatus, text: textOut, error: res.error })
        }
      })
      .catch(async (err) => {
        if (turnState.settled) return
        const isAbort = err?.name === 'AbortError' || abortController.signal.aborted
        await finalizeTurn({
          status: isAbort ? 'stopped' : 'failed',
          text: sessionWaiters.get(sessionId)?.chunks?.join('') ?? '',
          error: err?.message ?? String(err),
        })
      })

    if (waitGraceMs <= 0) {
      return settledPromise
    }

    let timer
    const gracePromise = new Promise(resolve => {
      timer = setTimeout(() => {
        if (!turnState.settled) {
          turnState.yielded = true
          emitRoomEvent({
            type: 'room-progress',
            roomId,
            botId,
            workId,
            callId,
            status: 'working',
            elapsedMs: Date.now() - turnState.startedAt,
          })
          resolve({
            accepted: true,
            status: 'working',
            yielded: true,
            workId,
            callId,
            sessionId,
          })
        }
      }, waitGraceMs)
      timer.unref?.()
    })

    const result = await Promise.race([settledPromise, gracePromise])
    clearTimeout(timer)
    return result
  }

  function enqueueRoomWork(roomId, fn) {
    const prev = roomQueues.get(roomId) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    roomQueues.set(roomId, next)
    next.finally(() => {
      if (roomQueues.get(roomId) === next) roomQueues.delete(roomId)
    })
    return next
  }

  async function wakeInvitedSpeakers({ room, inviteRoute, triggerText, senderLabel, ordered = false }) {
    const stateObj = getState()
    const memberBots = (room.members ?? []).map(id => stateObj.bots?.[id]).filter(Boolean)
    const recipients = addressedMembers(inviteRoute, memberBots, null)
    if (recipients.length === 0) return []

    const runOne = (bot) => runMemberTurn({
      roomId: room.id,
      botId: bot.id,
      triggerText,
      senderLabel,
      routeKind: 'invite',
    })

    if (ordered || inviteRoute.ordered) {
      const results = []
      await enqueueRoomWork(room.id, async () => {
        for (const bot of recipients) {
          const latestRoom = findRoom(getState(), room.id)
          if (!latestRoom || (latestRoom.stoppedAt && latestRoom.stoppedAt > Date.now() - 5)) break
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
  } = {}) {
    assertWritable(scheduler?.isReadOnly)
    const stateObj = getState()
    const cleanName = validateRoomName(name, stateObj)
    const memberIds = validateMembers(members, stateObj)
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
    const resolvedPermission = validatePermission(permission)
    const { workDir: cleanDir, extraDirs: cleanExtras } = await resolveRoomWorkDirs(work_dir ?? workDir, extra_dirs ?? extraDirs)
    const workingSections = structuredClone(stateObj.sections ?? [])
    const workingState = { ...stateObj, sections: workingSections }
    const resolvedSectionId = roster?.resolveSectionInput?.(workingState, { section, sectionId })
    const sectionsChanged = resolvedSectionId && workingSections.length !== (stateObj.sections ?? []).length

    if (cleanDir) {
      await extraFolders?.approveFolder?.(cleanDir, { label: `group:${cleanName}` })
    }
    if (cleanExtras.length > 0) {
      await extraFolders?.approveExtraDirs?.(cleanExtras, { label: `group:${cleanName}` })
    }

    const roomId = `room-${randomUUID().slice(0, 8)}`
    const room = {
      id: roomId,
      name: cleanName,
      named: true,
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
    return structuredClone(room)
  }

  async function updateGroup(roomRef, patch = {}) {
    assertWritable(scheduler?.isReadOnly)
    const stateObj = getState()
    const existing = pickRoom(roomRef, stateObj)
    if (!existing) throw new BotError('not_found', `Group "${String(roomRef ?? '')}" does not exist.`)

    const nextName = patch.name !== undefined ? validateRoomName(patch.name, stateObj, existing.id) : existing.name
    const nextMembers = patch.members !== undefined ? validateMembers(patch.members, stateObj) : [...(existing.members ?? [])]

    let nextAdmin = existing.admin
    if (patch.admin !== undefined) {
      if (patch.admin === null || patch.admin === '') {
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
    const nextPermission = patch.permission !== undefined ? validatePermission(patch.permission) : (existing.permission ?? 'default')

    const nextDirInput = patch.work_dir !== undefined ? patch.work_dir : (patch.workDir !== undefined ? patch.workDir : existing.workDir)
    const nextExtraInput = patch.extra_dirs !== undefined ? patch.extra_dirs : (patch.extraDirs !== undefined ? patch.extraDirs : existing.extraDirs)
    const { workDir: cleanDir, extraDirs: cleanExtras } = await resolveRoomWorkDirs(nextDirInput, nextExtraInput)

    if (cleanDir && cleanDir !== existing.workDir) {
      await extraFolders?.approveFolder?.(cleanDir, { label: `group:${nextName}` })
    }
    if (cleanExtras.length > 0) {
      await extraFolders?.approveExtraDirs?.(cleanExtras, { label: `group:${nextName}` })
    }

    const hasSectionPatch = patch.section !== undefined || patch.sectionId !== undefined
    const workingSections = hasSectionPatch ? structuredClone(stateObj.sections ?? []) : null
    const nextSectionId = hasSectionPatch
      ? roster?.resolveSectionInput?.({ ...stateObj, sections: workingSections }, { section: patch.section, sectionId: patch.sectionId })
      : existing.sectionId
    const sectionsChanged = Boolean(hasSectionPatch && workingSections && workingSections.length !== (stateObj.sections ?? []).length)

    const removedMembers = (existing.members ?? []).filter(id => !nextMembers.includes(id))
    for (const removedId of removedMembers) {
      await stopRoomMember(existing.id, removedId, { reason: 'Removed from group', quiet: true })
      const sid = existing.sessions?.[removedId]
      if (sid) {
        await extraFolders?.clearWritableRoots?.(sid)
      }
    }

    const updatedRoom = await mutateState((draft) => {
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

    for (const removedId of removedMembers) {
      await groupGoals()?.goalMemberRemoved?.(existing.id, removedId)?.catch?.(() => {})
      await groupTasks()?.taskCancel?.(existing.id, removedId, 'Removed from group')?.catch?.(() => {})
    }
    if (!nextAdmin && existing.admin) {
      await groupGoals()?.goalAdminCleared?.(existing.id, 'Group admin was cleared')?.catch?.(() => {})
    }

    for (const botId of updatedRoom?.members ?? []) {
      const sid = updatedRoom.sessions?.[botId]
      const bot = getState().bots?.[botId]
      if (sid && bot) {
        await runtimeConfig?.applyPermission?.(bot, sid, updatedRoom)
        await extraFolders?.syncWritableRoots?.(sid, effectiveRootsForMember(updatedRoom, bot))
      }
    }

    onStateChanged()
    emitRoomEvent({ type: 'room-updated', roomId: existing.id, room: structuredClone(updatedRoom) })
    return structuredClone(updatedRoom)
  }

  async function deleteGroup(roomRef) {
    assertWritable(scheduler?.isReadOnly)
    const stateObj = getState()
    const existing = pickRoom(roomRef, stateObj)
    if (!existing) throw new BotError('not_found', `Group "${String(roomRef ?? '')}" does not exist.`)

    await stopRoomWork(existing.id, { reason: 'Group deleted', quiet: true })
    await roomReports()?.forgetRoomReports?.(existing)
    for (const sid of Object.values(existing.sessions ?? {})) {
      if (sid) await extraFolders?.clearWritableRoots?.(sid)
    }
    ledger?.drop?.(groupBook(existing.id))

    await mutateState((draft) => {
      if (draft.rooms) delete draft.rooms[existing.id]
    })
    onStateChanged()
    emitRoomEvent({ type: 'room-deleted', roomId: existing.id })
    return { deleted: true, roomId: existing.id, name: existing.name }
  }

  async function postUserMessage({
    roomId,
    text,
    files,
    authorName = 'User',
    fromBotId = null,
    intent = 'chat',
    to,
    report_back = false,
    callerWorkId,
    fromSessionId,
  } = {}) {
    assertWritable(scheduler?.isReadOnly)
    const stateObj = getState()
    const room = pickRoom(roomId, stateObj)
    if (!room) throw new BotError('not_found', `Group "${String(roomId ?? '')}" does not exist.`)
    const cleanText = trimString(text)
    if (!cleanText) throw new BotError('invalid', 'Message text is required.')

    const memberBots = (room.members ?? []).map(id => stateObj.bots?.[id]).filter(Boolean)
    const explicitTo = Array.isArray(to) ? to.map(ref => resolveMemberBot(stateObj, ref)).filter(b => b && room.members.includes(b.id)) : []
    const mentions = parseMentions(cleanText, memberBots)

    let route
    if (intent === 'notice') {
      route = roomVisible()
    } else if (explicitTo.length > 0) {
      route = resolveUserInvite({
        members: memberBots,
        adminId: room.admin,
        mode: room.mode ?? 'admin',
        mentions: { all: false, found: explicitTo },
      })
    } else {
      route = resolveUserInvite({
        members: memberBots,
        adminId: room.admin,
        mode: room.mode ?? 'admin',
        mentions,
      })
    }

    let reportHandle = null
    if (intent === 'request' && report_back === true) {
      if (!fromBotId) throw new BotError('invalid', 'report_back requires a calling Bot session.')
      const callerOwner = fromSessionId ? ownerOf?.(fromSessionId) : undefined
      reportHandle = roomReports()?.openRoomReportCall?.(room, {
        botId: fromBotId,
        name: authorName,
        status: 'tracking',
        fromSeq: (room.seq ?? 0) + 1,
        ids: addressedMembers(route, memberBots, fromBotId).map(b => b.id),
        parentWorkId: callerWorkId,
        ...(callerOwner?.task?.id ? { fromTaskId: callerOwner.task.id } : {}),
        ...(callerOwner?.room?.id ? { fromRoomId: callerOwner.room.id } : {}),
      })
    }

    const row = await mutateRoom(room.id, (target) => {
      delete target.stoppedAt
      delete target.idlePaused
      return appendRoomRow(target, {
        from: fromBotId ?? 'user',
        fromName: authorName,
        text: cleanText,
        ...(Array.isArray(files) && files.length > 0 ? { files } : {}),
        route,
        intent,
        ...(reportHandle?.id ? { reportId: reportHandle.id, reportWorkId: reportHandle.workId } : {}),
      })
    })

    await groupGoals()?.goalUserMessage?.(room.id)?.catch?.(() => {})

    if (intent !== 'notice') {
      const latestRoom = findRoom(getState(), room.id)
      void wakeInvitedSpeakers({
        room: latestRoom,
        inviteRoute: route,
        triggerText: cleanText,
        senderLabel: authorName,
        ordered: Boolean(route?.ordered),
      }).finally(() => {
        void roomReports()?.settleRoomReports?.(room.id)
      })
    } else {
      await roomReports()?.settleRoomReports?.(room.id)
    }

    return {
      ok: true,
      roomId: room.id,
      seq: row?.seq ?? 0,
      row,
      route,
      ...(reportHandle ? { reportBack: reportHandle } : {}),
    }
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
    if (!room) throw new BotError('not_found', `Group "${String(roomId ?? '')}" does not exist.`)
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

    const targetSessionId = await ensureMemberSession(room, targetBot)
    let childWorkId
    let callId = `gcall-${randomUUID().slice(0, 8)}`

    if (writableCoordDb()) {
      const db = coordDb()
      const createdWork = db.createWork({
        botId: targetBot.id,
        kind: 'room_work',
        originKind: 'group',
        roomId: room.id,
        logicalAddress: roomMemberAddress(room.id, targetBot.id),
        parentWorkId,
        status: 'queued',
        sessionId: targetSessionId,
        workspaceDir: room.workDir || undefined,
        title: `${room.name}: ${callerBot.name} -> ${targetBot.name}`,
        meta: { callerBotId: callerBot.id, routeKind: 'call', follows },
      })
      childWorkId = createdWork.work.workId
      if (parentWorkId) {
        const callRes = db.createCall({
          callId,
          parentWorkId,
          childWorkId,
          callerBotId: callerBot.id,
          calleeBotId: targetBot.id,
          visibleScope: 'room',
          roomId: room.id,
          initialMessage: { text: cleanText },
          meta: follows ? { follows } : undefined,
        })
        callId = callRes.call.callId
        db.parkWaiting(parentWorkId)
      }
    }

    const route = roomCall([targetBot.id], { expectsResult: true, follows, callId, parentWorkId })
    await mutateRoom(room.id, (target) => appendRoomRow(target, {
      from: callerBot.id,
      fromName: callerBot.name,
      to: [targetBot.id],
      text: cleanText,
      route,
      callId,
    }))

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
        message: `${targetBot.name} is working on call ${callId} in group "${room.name}" (yielded after ${graceMs}ms).`,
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

  async function stopRoomMember(roomRef, botRef, { reason = 'Stopped by user', quiet = false } = {}) {
    const stateObj = getState()
    const room = pickRoom(roomRef, stateObj)
    if (!room) throw new BotError('not_found', `Group "${String(roomRef ?? '')}" does not exist.`)
    const bot = resolveMemberBot(stateObj, botRef)
    if (!bot) throw new BotError('not_found', `Bot "${String(botRef ?? '')}" does not exist.`)

    const key = `${room.id}:${bot.id}`
    const sessionId = room.sessions?.[bot.id]
    if (sessionId) {
      approvals?.cancelApprovalsForSession?.(sessionId)
      const liveAgent = ctx.agents?.get?.(sessionId)
      if (typeof liveAgent?.cancel === 'function') {
        try { liveAgent.cancel({ kind: 'hook', reason }) } catch { /* ignore */ }
      } else if (typeof ctx.sessionController?.cancel === 'function') {
        await ctx.sessionController.cancel({ sessionId }).catch(() => {})
      }
    }

    const active = activeSpeakers.get(key)
    if (active) {
      active.abortController?.abort?.()
      const waiter = sessionWaiters.get(active.sessionId)
      sessionWaiters.delete(active.sessionId)
      if (waiter) {
        await waiter.settle({ status: 'stopped', text: waiter.chunks.join(''), error: reason })
      } else {
        activeSpeakers.delete(key)
      }
    }

    if (writableCoordDb()) {
      const works = coordDb().listWorks({ botId: bot.id, kind: 'room_work', roomId: room.id, activeOnly: true })
      for (const work of works) {
        try {
          coordDb().stopWork(work.workId, { reason, by: 'user' })
        } catch { /* already terminal */ }
      }
    }

    if (!quiet) {
      await mutateRoom(room.id, (target) => appendRoomRow(target, {
        from: 'system',
        fromName: 'System',
        text: `${bot.name} stopped (${reason}).`,
        route: roomVisible(),
      }))
      await groupGoals()?.goalTaskReset?.(room.id, bot.id, reason)?.catch?.(() => {})
      await groupTasks()?.blockTasks?.(room.id, bot.id, { cause: 'stopped' })?.catch?.(() => {})
      onStateChanged()
      emitRoomEvent({ type: 'room-stopped', roomId: room.id, botId: bot.id, reason })
    }
    return { stopped: true, roomId: room.id, botId: bot.id }
  }

  async function stopRoomWork(roomRef, { reason = 'Stopped all group work', quiet = false } = {}) {
    const stateObj = getState()
    const room = pickRoom(roomRef, stateObj)
    if (!room) throw new BotError('not_found', `Group "${String(roomRef ?? '')}" does not exist.`)

    const now = Date.now()
    for (const botId of room.members ?? []) {
      await stopRoomMember(room.id, botId, { reason, quiet: true })
    }
    roomReports()?.stopRoomReports?.(room.id)

    if (writableCoordDb()) {
      const works = coordDb().listWorks({ kind: 'room_work', roomId: room.id, activeOnly: true })
      for (const work of works) {
        try {
          coordDb().stopWork(work.workId, { reason, by: 'user' })
        } catch { /* ignore */ }
      }
    }

    await mutateRoom(room.id, (target) => {
      target.stoppedAt = now
      if (!quiet) {
        appendRoomRow(target, {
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
      emitRoomEvent({ type: 'room-stopped', roomId: room.id, all: true, reason })
    }
    return { stopped: true, roomId: room.id }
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
      await groupTasks()?.taskCancel?.(roomId, deletedBotId, 'Bot deleted')?.catch?.(() => {})
    }
    if (writableCoordDb()) {
      const activeWorks = coordDb().listWorks({ botId: deletedBotId, kind: 'room_work', activeOnly: true })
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

  async function adoptRoomWorks() {
    if (!writableCoordDb()) return
    const interrupted = coordDb().listInterruptedWorks()
    const touchedRooms = new Set()
    for (const work of interrupted) {
      if (work.kind !== 'room_work') continue
      if (work.originKind === 'group') {
        if (work.roomId) touchedRooms.add(work.roomId)
        try {
          coordDb().settleWork({
            workId: work.workId,
            outcome: 'failed',
            force: true,
            error: { code: 'coordination/restarted', message: 'Host restarted during active group turn' },
          })
        } catch { /* ignore */ }
      }
    }
    for (const roomId of touchedRooms) {
      await groupGoals()?.goalBlock?.(roomId, { cause: 'restarted' })?.catch?.(() => {})
      await groupTasks()?.blockTasks?.(roomId, undefined, { cause: 'restarted' })?.catch?.(() => {})
      await roomReports()?.settleRoomReports?.(roomId, { startup: true })
    }
  }

  function hasActiveRoomTurns(roomId) {
    return listActiveRoomSpeakers(roomId).length > 0
  }

  function hasActiveRoomCalls(roomId) {
    if (!hasCoordDb()) return false
    const works = coordDb().listWorks({ kind: 'room_work', roomId, activeOnly: true })
    return works.some(w => w.originKind === 'group')
  }

  function activeInRoom(roomId) {
    return new Set(listActiveRoomSpeakers(roomId).map(s => s.botId))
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

  function requireCallerScope(context) {
    const sid = context?.agent?.id ?? context?.agent?.sessionId ?? context?.agent?.session?.id ?? context?.sessionId
    const owner = ownerOf?.(sid)
    if (!owner?.bot) {
      throw new BotError('forbidden', 'Only a Bot session can call group tools.')
    }
    return { sid, owner, bot: owner.bot }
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
      name: { type: 'string', required: true, description: 'Unique group name.' },
      members: { type: 'array', required: true, items: { type: 'string' }, description: '2-12 Bot names or IDs.' },
      admin: { type: 'string', description: 'Optional admin Bot name or ID within members.' },
      reply_mode: { type: 'string', enum: ['admin', 'everyone'], description: 'Default responder mode.' },
      notice: { type: 'string', description: 'Optional pinned group notice (max 2000 chars).' },
      work_dir: { type: 'string', description: 'Optional shared working directory.' },
      extra_dirs: { type: 'array', items: { type: 'string' }, description: 'Up to 8 extra readable/writable directories.' },
      permission: { type: 'string', enum: ['default', 'full', 'plan'], description: 'Unified permission preset for members.' },
      section: { type: 'string', description: 'Optional sidebar section name or ID.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, context) {
      const { owner } = requireCallerScope(context)
      assertMainBot(owner, 'create groups')
      const room = await createGroup(args)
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
    description: 'Modify an existing group room name, members, admin, reply mode, notice, or permission settings.',
    parameters: {
      group: { type: 'string', required: true, description: 'Group ID or name.' },
      name: { type: 'string', description: 'New unique group name.' },
      members: { type: 'array', items: { type: 'string' }, description: 'Updated 2-12 member Bot names or IDs.' },
      admin: { type: 'string', description: 'New admin Bot name or ID.' },
      reply_mode: { type: 'string', enum: ['admin', 'everyone'], description: 'Responder mode.' },
      notice: { type: 'string', description: 'Updated pinned notice (max 2000 chars).' },
      work_dir: { type: 'string', description: 'Updated working directory (Main Bot only).' },
      extra_dirs: { type: 'array', items: { type: 'string' }, description: 'Updated extra directories (Main Bot only).' },
      permission: { type: 'string', enum: ['default', 'full', 'plan'], description: 'Permission preset.' },
      section: { type: 'string', description: 'Sidebar section (Main Bot only).' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, context) {
      const { owner } = requireCallerScope(context)
      const room = pickRoom(args?.group, getState())
      if (!room) throw new BotError('not_found', `Group "${String(args?.group ?? '')}" does not exist.`)
      assertGroupManager(owner, room, 'update this group')
      const touchesHostConfig = args?.work_dir !== undefined || args?.extra_dirs !== undefined || args?.section !== undefined
      if (touchesHostConfig && !isMain?.(owner?.bot?.id)) {
        throw new BotError('forbidden', 'Only a Main Bot can change group work_dir, extra_dirs, or section.')
      }
      const updated = await updateGroup(room.id, args)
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
      const res = await deleteGroup(args?.group)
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
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, context) {
      const { sid, owner, bot } = requireCallerScope(context)
      const room = pickRoom(args?.group, getState())
      if (!room) throw new BotError('not_found', `Group "${String(args?.group ?? '')}" does not exist.`)
      assertGroupReader(owner, room)
      if (owner.groupMember && owner.room?.id === room.id && isSpeakingInRoom(bot.id, room.id)) {
        throw new BotError('forbidden', 'You cannot call omnimux_bot_group_post during your own speaking turn in this group; reply directly instead.')
      }
      const intent = args?.intent ?? 'request'
      if (intent === 'notice' && args?.report_back === true) {
        throw new BotError('invalid', 'report_back cannot be enabled when intent is notice.')
      }
      const activeWork = writableCoordDb() ? coordDb().getWorkBySessionId(sid) : undefined
      const res = await postUserMessage({
        roomId: room.id,
        text: args?.text,
        authorName: bot.name,
        fromBotId: bot.id,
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
      if (!room) throw new BotError('not_found', `Group "${String(args?.group ?? '')}" does not exist.`)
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

  const tools = [groupCreateTool, groupUpdateTool, groupDeleteTool, groupPostTool, groupReadTool]
  const disposers = []
  if (typeof ctx.tools?.register === 'function') {
    for (const tool of tools) {
      const off = ctx.tools.register(tool)
      if (typeof off === 'function') disposers.push(off)
    }
  }

  return {
    pickRoom: (ref) => pickRoom(ref, getState()),
    createGroup,
    updateGroup,
    deleteGroup,
    postUserMessage,
    readRoomHistory,
    ensureMemberSession,
    callInGroup,
    stopRoomMember,
    stopRoomWork,
    triggerGoalTurn,
    roomRowsView,
    isSpeakingInRoom,
    listActiveRoomSpeakers,
    hasActiveRoomTurns,
    hasActiveRoomCalls,
    activeInRoom,
    onBotDeleted,
    adoptRoomWorks,
    tools,
    close() {
      disposed = true
      offTurnEvents()
      for (const active of activeSpeakers.values()) {
        active.abortController?.abort?.()
      }
      activeSpeakers.clear()
      sessionWaiters.clear()
      for (const off of disposers.splice(0)) {
        try { off() } catch { /* ignore */ }
      }
    },
  }
}
