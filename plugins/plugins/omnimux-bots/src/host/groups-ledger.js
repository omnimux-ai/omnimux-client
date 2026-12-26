import { randomUUID } from 'node:crypto'
import { roomVisible } from '../vendor/room-message.js'
import { searchGroupBook } from './group-search.js'
import { canonicalDir } from './scheduler.js'
import { observe, provisionSession, workspaceDirectoryOf } from './sessions.js'
import { BotError } from './state.js'
import {
  postReceipt,
  registerInvitations,
  roomPostKey,
} from './room-posts.js'
import {
  DEFAULT_READ_LIMIT,
  MAX_READ_LIMIT,
  ROOM_LOG_CACHE_MAX,
  ROOM_WORK_GRACE_MS,
  assertWritable,
  effectiveRoomRoots,
  effectiveRootsForMember,
  groupBook,
  pickRoom,
  relayContextBook,
  trimString,
} from './groups-helpers.js'

export const ROOM_PAGE_MAX_BYTES = 1024 * 1024

export function boundRoomPageRows(rows, { fromEnd = true, anchorIndex, maxBytes = ROOM_PAGE_MAX_BYTES } = {}) {
  if (!Array.isArray(rows) || rows.length === 0 || !Number.isFinite(maxBytes) || maxBytes <= 0) {
    return { rows: Array.isArray(rows) ? rows : [], trimmed: false }
  }
  if (Number.isInteger(anchorIndex) && anchorIndex >= 0 && anchorIndex < rows.length) {
    let lo = anchorIndex
    let hi = anchorIndex
    let usedBytes = Buffer.byteLength(JSON.stringify(rows[anchorIndex]), 'utf8') + 1
    let canLeft = lo > 0
    let canRight = hi + 1 < rows.length
    while (canLeft || canRight) {
      if (canLeft) {
        const size = Buffer.byteLength(JSON.stringify(rows[lo - 1]), 'utf8') + 1
        if (usedBytes + size <= maxBytes) {
          lo -= 1
          usedBytes += size
          canLeft = lo > 0
        } else {
          canLeft = false
        }
      }
      if (canRight) {
        const size = Buffer.byteLength(JSON.stringify(rows[hi + 1]), 'utf8') + 1
        if (usedBytes + size <= maxBytes) {
          hi += 1
          usedBytes += size
          canRight = hi + 1 < rows.length
        } else {
          canRight = false
        }
      }
    }
    const kept = rows.slice(lo, hi + 1)
    return { rows: kept, trimmed: kept.length < rows.length }
  }
  const kept = []
  let usedBytes = 0
  if (fromEnd) {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const size = Buffer.byteLength(JSON.stringify(rows[i]), 'utf8') + 1
      if (kept.length > 0 && usedBytes + size > maxBytes) break
      kept.push(rows[i])
      usedBytes += size
    }
    kept.reverse()
  } else {
    for (let i = 0; i < rows.length; i += 1) {
      const size = Buffer.byteLength(JSON.stringify(rows[i]), 'utf8') + 1
      if (kept.length > 0 && usedBytes + size > maxBytes) break
      kept.push(rows[i])
      usedBytes += size
    }
  }
  return { rows: kept, trimmed: kept.length < rows.length }
}

export function createGroupLedger({
  ctx,
  getState,
  scheduler,
  extraFolders,
  runtimeConfig,
  ledger,
  getTeamDir,
  emitRoomEvent,
  onStateChanged,
  onRoomRowsChanged,
  graceMs,
  warn,
  runtime,
  memberStops,
  roomSessionInflight,
  runLocked,
  roomReports,
  findRoom,
  coordDb,
  writableCoordDb,
  mutateRoom,
  watchMemberRead,
  resolveRoomTargetLocation,
  restoreOpeningPost,
}) {
  const historyIndexCache = new WeakMap()

  function getHistoryIndex(rows) {
    const cached = historyIndexCache.get(rows)
    const canResume = cached !== undefined
      && rows.length >= cached.len
      && (cached.len === 0 || (rows[0] === cached.first && rows[cached.len - 1] === cached.last))
    if (canResume && rows.length === cached.len) return cached
    const index = canResume
      ? cached
      : {
          len: 0,
          first: undefined,
          last: undefined,
          ascending: true,
          lastSeq: -Infinity,
          seqToIndex: new Map(),
        }
    for (let i = index.len; i < rows.length; i += 1) {
      const s = rows[i]?.seq
      if (Number.isInteger(s)) {
        if (s <= index.lastSeq) index.ascending = false
        else index.lastSeq = s
        if (!index.seqToIndex.has(s)) index.seqToIndex.set(s, i)
      } else {
        index.ascending = false
      }
    }
    index.len = rows.length
    index.first = rows[0]
    index.last = rows[rows.length - 1]
    if (!canResume) historyIndexCache.set(rows, index)
    return index
  }

  function lowerBoundRows(rows, minExclusive) {
    let lo = 0
    let hi = rows.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if ((rows[mid]?.seq ?? 0) > minExclusive) hi = mid
      else lo = mid + 1
    }
    return lo
  }

  function upperBoundBefore(rows, maxExclusive) {
    let lo = 0
    let hi = rows.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if ((rows[mid]?.seq ?? 0) < maxExclusive) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  function persistedCheck(book) {
    if (typeof ledger?.persistedSnapshot === 'function') {
      const check = ledger.persistedSnapshot(book)
      if (typeof check === 'function') return check
    }
    if (typeof ledger?.isPersisted === 'function') {
      return record => ledger.isPersisted(book, record) === true
    }
    return () => true
  }

  async function reconcileLedger(room, postingKey) {
    if (!ledger) return
    const book = groupBook(room.id)
    const previous = room.seq ?? 0
    const restored = await ledger.reconcileRoom(book, room)
    if (restored.seq > previous && writableCoordDb()) {
      const persisted = persistedCheck(book)
      // Only the uncommitted tail can contain intents without recipient records.
      for (const row of ledger.after(book, previous)) {
        if (!persisted(row)) continue
        registerInvitations(coordDb(), room, row, roomReports())
        if (!runtime.adopting && row.openingPost && row.postKey && row.postKey !== postingKey && row.intent !== 'notice') {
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

  function readRoomHistory(roomId, { seq, beforeSeq, afterSeq, limit = DEFAULT_READ_LIMIT, query, maxBytes = ROOM_PAGE_MAX_BYTES } = {}) {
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
      const index = rows.length > 0 ? getHistoryIndex(rows) : undefined
      const center = index !== undefined ? (index.seqToIndex.get(seq) ?? -1) : -1
      if (center === -1) {
        return { roomId: room.id, name: room.name, seq: room.seq ?? 0, rows: [], hasMore: false }
      }
      const half = Math.floor(boundedLimit / 2)
      const start = Math.max(0, center - half)
      const rawSlice = rows.slice(start, start + boundedLimit)
      const bounded = boundRoomPageRows(rawSlice, { anchorIndex: center - start, maxBytes })
      return {
        roomId: room.id,
        name: room.name,
        seq: room.seq ?? 0,
        rows: bounded.rows,
        hasMore: start > 0 || bounded.trimmed,
      }
    }

    const index = rows.length > 0 ? getHistoryIndex(rows) : undefined
    if (index?.ascending) {
      const start = Number.isInteger(afterSeq) ? lowerBoundRows(rows, afterSeq) : 0
      const end = Number.isInteger(beforeSeq) ? upperBoundBefore(rows, beforeSeq) : rows.length
      const count = Math.max(0, end - start)
      const hasMore = count > boundedLimit
      const rawSlice = Number.isInteger(afterSeq)
        ? rows.slice(start, Math.min(end, start + boundedLimit))
        : rows.slice(Math.max(start, end - boundedLimit), end)
      const bounded = boundRoomPageRows(rawSlice, { fromEnd: !Number.isInteger(afterSeq), maxBytes })
      return {
        roomId: room.id,
        name: room.name,
        seq: room.seq ?? 0,
        rows: bounded.rows,
        hasMore: hasMore || bounded.trimmed,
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
    const rawSlice = Number.isInteger(afterSeq)
      ? filtered.slice(0, boundedLimit)
      : filtered.slice(-boundedLimit)
    const bounded = boundRoomPageRows(rawSlice, { fromEnd: !Number.isInteger(afterSeq), maxBytes })
    return {
      roomId: room.id,
      name: room.name,
      seq: room.seq ?? 0,
      rows: bounded.rows,
      hasMore: hasMore || bounded.trimmed,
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
      getState,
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
      const expectedCwd = targetLoc.cwd ?? workspaceDirectoryOf(ctx, targetLoc.workspaceId)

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
        getState,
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

  return {
    reconcileLedger,
    appendRoomRow,
    publishRow,
    readRelayReceipt,
    readRelayCoverage,
    discardRelayContexts,
    logRoomRow,
    readRoomHistory,
    ensureMemberSession,
    ensureRoomSession,
  }
}
