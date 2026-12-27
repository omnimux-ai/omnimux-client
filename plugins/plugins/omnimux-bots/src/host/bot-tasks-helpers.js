import { appendFile, chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { buildFallbackContext } from '../vendor/context-pack.js'
import { redactSecretsForLog } from '../vendor/secret-mask.js'
import { BOTS_SOURCE_KIND, HANDOFF_ACK, headOf, sliceSafe, textOf } from './delivery.js'

export const TITLE_MAX = 80
export const BRIEF_KEPT = 4000
export const TEXT_KEPT = 2000
export const FORK_CONTEXT_RATIO_LIMIT = 0.6
export const FORK_EVENT_COUNT_LIMIT = 600
export const FALLBACK_SUMMARY_MAX_CHARS = 4000
export const REPORT_DEFAULT_LIMIT = 8000
export const REPORT_MAX_LIMIT = 16000
export const TERMINAL_TASK_STATUSES = new Set(['done', 'failed', 'stopped'])
export const SEND_ADMISSIONS_MAX_ENTRIES = 4096
export const SEND_ADMISSIONS_COMPACT_THRESHOLD = 6144
export const MAX_REISSUED_RPC_IDS = 128

export function normalizeBurnedTurnError(raw) {
  if (raw === null || raw === undefined) return undefined
  if (typeof raw === 'string') {
    const cleaned = sliceSafe(redactSecretsForLog(raw.trim()), 500).trim()
    return cleaned === '' ? undefined : { message: cleaned }
  }
  if (typeof raw !== 'object') return undefined
  let code = typeof raw.code === 'string' && raw.code.trim() !== '' ? raw.code.trim() : undefined
  const rawMsg = typeof raw.message === 'string' ? raw.message.trim() : ''
  const authLike = code === 'AUTH' || code === 'HTTP_401' || code === 'HTTP_403'
    || raw.status === 401 || raw.status === 403
  if (authLike && (code === undefined || code === 'UNKNOWN' || code === 'HTTP_401' || code === 'HTTP_403')) {
    code = 'AUTH'
  }
  const message = authLike || rawMsg === ''
    ? undefined
    : sliceSafe(redactSecretsForLog(rawMsg), 500).trim() || undefined
  if (code === undefined && message === undefined) return undefined
  return {
    ...(code !== undefined ? { code } : {}),
    ...(message !== undefined ? { message } : {}),
  }
}

export function promptBurnedInEvents(events, requestId, { running = false } = {}) {
  if (!Array.isArray(events) || typeof requestId !== 'string' || requestId === '') return { burned: false }
  const matches = msg => msg?.id === requestId || msg?.source?.rpcId === requestId || msg?.source?.idempotencyKey === requestId
  const pending = { __proto__: null, 'next-turn': [], 'next-step': [] }
  let everInserted = false
  let hasUserMessage = false
  let claimedInTurn = false
  let turnError
  for (const ev of events) {
    if (ev?.type === 'turn/end') {
      if (claimedInTurn) {
        turnError = ev.data?.reason?.kind === 'error'
          ? (normalizeBurnedTurnError(ev.data.reason.error ?? ev.data.reason.failure) ?? {})
          : undefined
        claimedInTurn = false
      }
      continue
    }
    if (ev?.type === 'user/message') {
      for (const id of [ev.data?.id, ev.data?.message?.id, ev.data?.source?.rpcId, ev.data?.source?.idempotencyKey]) {
        if (id === requestId) {
          hasUserMessage = true
          claimedInTurn = false
          turnError = undefined
        }
      }
    } else if (ev?.type === 'agent/inbox/spliced' && ev.data) {
      const inbox = pending[ev.data.target]
      if (inbox !== undefined) {
        const start = ev.data.start
        const removedCount = ev.data.removedCount ?? 0
        const inserted = Array.isArray(ev.data.inserted) ? ev.data.inserted : []
        if (Number.isSafeInteger(start) && start >= 0 && start <= inbox.length
          && Number.isSafeInteger(removedCount) && removedCount >= 0 && start + removedCount <= inbox.length) {
          const removed = inbox.splice(start, removedCount, ...inserted)
          for (const msg of inserted) {
            if (matches(msg)) {
              everInserted = true
              claimedInTurn = false
              turnError = undefined
            }
          }
          if (inserted.length === 0 && ev.data.outcome !== 'canceled' && ev.data.outcome !== 'cancelled') {
            for (const msg of removed) {
              if (matches(msg)) claimedInTurn = true
            }
          }
        }
      }
    }
  }
  const pendingInInbox = pending['next-turn'].some(matches) || pending['next-step'].some(matches)
  if (!everInserted || hasUserMessage || pendingInInbox || (running && claimedInTurn)) {
    return { burned: false }
  }
  return { burned: true, ...(turnError !== undefined ? { turnError } : {}) }
}

/**
 * Async durable `send-admissions.jsonl` index under `join(dshHome, 'omnimux', 'bots', 'send-admissions.jsonl')`.
 * Strictly uses `node:fs/promises` (never sync I/O on the host main thread).
 */
export function createSendAdmissionsIndex({ path: filePath, warn = () => {} } = {}) {
  const durableSendIndex = new Map() // ownerKey -> Map<requestId, Set<sessionId>>
  const durableReissuedRpcIds = new Map() // ownerKey -> Map<fromRpcId, toRpcId>
  const pendingEntries = new Map() // `${ownerKey}\n${requestId}` -> Set<sessionId> (while awaiting ensureLoaded)
  const entryRing = [] // bounded recent records for async compaction
  let lineCount = 0
  let loaded = false
  let healthy = typeof filePath === 'string' && filePath !== ''
  let disposed = false
  let loadPromise = null
  let writeChain = Promise.resolve()

  const pendingKeyOf = (ownerKey, requestId) => `${ownerKey}\n${requestId}`
  const addPending = (ownerKey, requestId, sessionId) => {
    const k = pendingKeyOf(ownerKey, requestId)
    let set = pendingEntries.get(k)
    if (set === undefined) {
      set = new Set()
      pendingEntries.set(k, set)
    }
    set.add(sessionId)
  }
  const removePending = (ownerKey, requestId, sessionId) => {
    const k = pendingKeyOf(ownerKey, requestId)
    const set = pendingEntries.get(k)
    if (set === undefined) return
    set.delete(sessionId)
    if (set.size === 0) pendingEntries.delete(k)
  }

  const addReissueAlias = (ownerKey, fromRpcId, toRpcId) => {
    if (typeof ownerKey !== 'string' || ownerKey === ''
      || typeof fromRpcId !== 'string' || fromRpcId === ''
      || typeof toRpcId !== 'string' || toRpcId === ''
      || fromRpcId === toRpcId) return false
    let aliases = durableReissuedRpcIds.get(ownerKey)
    if (aliases === undefined) {
      aliases = new Map()
      durableReissuedRpcIds.set(ownerKey, aliases)
    }
    if (aliases.get(fromRpcId) === toRpcId) return false
    aliases.set(fromRpcId, toRpcId)
    while (aliases.size > MAX_REISSUED_RPC_IDS) {
      aliases.delete(aliases.keys().next().value)
    }
    return true
  }

  const addEntry = (ownerKey, requestId, sessionId, alias, { timestamp, trackRing = true } = {}) => {
    if (typeof ownerKey !== 'string' || ownerKey === ''
      || typeof requestId !== 'string' || requestId === ''
      || typeof sessionId !== 'string' || sessionId === '') return false
    let changed = false
    let byRequest = durableSendIndex.get(ownerKey)
    if (byRequest === undefined) {
      if (durableSendIndex.size >= 512) durableSendIndex.delete(durableSendIndex.keys().next().value)
      byRequest = new Map()
      durableSendIndex.set(ownerKey, byRequest)
    }
    let sessions = byRequest.get(requestId)
    if (sessions === undefined) {
      if (byRequest.size >= SEND_ADMISSIONS_MAX_ENTRIES) byRequest.delete(byRequest.keys().next().value)
      sessions = new Set()
      byRequest.set(requestId, sessions)
    }
    if (!sessions.has(sessionId)) {
      sessions.add(sessionId)
      changed = true
    }
    if (typeof alias === 'string' && alias !== '' && alias !== requestId) {
      if (addReissueAlias(ownerKey, requestId, alias)) changed = true
      if (addEntry(ownerKey, alias, sessionId, undefined, { trackRing: false })) changed = true
    }
    if (changed && trackRing) {
      entryRing.push({
        o: ownerKey,
        r: requestId,
        s: sessionId,
        ...(alias !== undefined ? { a: alias } : {}),
        t: Number.isFinite(timestamp) ? timestamp : Date.now(),
      })
      if (entryRing.length > SEND_ADMISSIONS_MAX_ENTRIES) {
        entryRing.splice(0, entryRing.length - SEND_ADMISSIONS_MAX_ENTRIES)
      }
    }
    return changed
  }

  async function ensureLoaded() {
    if (loaded) return healthy
    if (loadPromise !== null) return loadPromise
    loadPromise = (async () => {
      if (disposed || typeof filePath !== 'string' || filePath === '') {
        loaded = true
        healthy = false
        return false
      }
      let raw
      try {
        raw = await readFile(filePath, 'utf8')
      } catch (error) {
        loaded = true
        if (error?.code === 'ENOENT') {
          healthy = true
          return true
        }
        healthy = false
        warn('omnimux-bots: could not read send-admissions index', error)
        return false
      }
      let ok = true
      const lines = raw.split('\n')
      const nonEmpty = lines.map(l => l.trim()).filter(Boolean)
      // Bound startup parse to the tail if an external file grew huge.
      const tail = nonEmpty.length > SEND_ADMISSIONS_COMPACT_THRESHOLD
        ? nonEmpty.slice(nonEmpty.length - SEND_ADMISSIONS_MAX_ENTRIES)
        : nonEmpty
      lineCount = nonEmpty.length
      for (const trimmed of tail) {
        try {
          const entry = JSON.parse(trimmed)
          if (typeof entry?.o !== 'string' || entry.o === ''
            || typeof entry?.r !== 'string' || entry.r === ''
            || typeof entry?.s !== 'string' || entry.s === ''
            || (entry?.a !== undefined && (typeof entry.a !== 'string' || entry.a === ''))) {
            ok = false
            continue
          }
          addEntry(entry.o, entry.r, entry.s, entry.a, { timestamp: entry.t })
        } catch {
          ok = false
        }
      }
      loaded = true
      healthy = ok
      if (!ok) {
        warn('omnimux-bots: send-admissions index contains invalid lines; fresh sends will run cold dedupe')
      }
      return healthy
    })()
    return loadPromise
  }

  async function compactFileLocked() {
    if (disposed || typeof filePath !== 'string' || filePath === '') return
    const temp = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
    const payload = entryRing.map(rec => JSON.stringify(rec)).join('\n')
    try {
      await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
      await writeFile(temp, payload ? `${payload}\n` : '', { encoding: 'utf8', mode: 0o600 })
      await chmod(temp, 0o600).catch(() => {})
      await rename(temp, filePath)
      await chmod(filePath, 0o600).catch(() => {})
      lineCount = entryRing.length
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      healthy = false
      warn('omnimux-bots: could not compact send-admissions index', error)
    }
  }

  function recordSendAttempt({ ownerKey, sessionId, requestId, promptRequestId } = {}) {
    if (disposed || typeof requestId !== 'string' || requestId === '' || requestId.startsWith('im:') || requestId.startsWith('api:')) {
      return Promise.resolve(false)
    }
    if (typeof sessionId !== 'string' || sessionId === '' || typeof ownerKey !== 'string' || ownerKey === '') {
      return Promise.resolve(false)
    }
    const alias = typeof promptRequestId === 'string' && promptRequestId !== '' && promptRequestId !== requestId
      ? promptRequestId
      : undefined
    if (typeof filePath !== 'string' || filePath === '') {
      addEntry(ownerKey, requestId, sessionId, alias)
      healthy = false
      return Promise.resolve(false)
    }
    addPending(ownerKey, requestId, sessionId)
    if (alias !== undefined) addPending(ownerKey, alias, sessionId)
    const op = writeChain.then(async () => {
      try {
        await ensureLoaded()
        if (disposed) return false
        const changed = addEntry(ownerKey, requestId, sessionId, alias)
        if (!changed) return healthy
        const record = {
          o: ownerKey,
          r: requestId,
          s: sessionId,
          ...(alias !== undefined ? { a: alias } : {}),
          t: Date.now(),
        }
        const dir = dirname(filePath)
        await mkdir(dir, { recursive: true, mode: 0o700 })
        const existed = await stat(filePath).then(() => true, () => false)
        await appendFile(filePath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 })
        if (!existed) {
          await chmod(filePath, 0o600).catch(() => {})
        }
        lineCount += 1
        if (lineCount > SEND_ADMISSIONS_COMPACT_THRESHOLD && healthy) {
          await compactFileLocked()
        }
        return true
      } catch (error) {
        healthy = false
        warn('omnimux-bots: could not append send-admissions index', error)
        return false
      } finally {
        removePending(ownerKey, requestId, sessionId)
        if (alias !== undefined) removePending(ownerKey, alias, sessionId)
      }
    })
    writeChain = op.then(() => undefined, () => undefined)
    return op
  }

  function hasRecorded(ownerKey, requestId) {
    if (typeof ownerKey !== 'string' || ownerKey === '' || typeof requestId !== 'string' || requestId === '') return false
    const sessions = durableSendIndex.get(ownerKey)?.get(requestId)
    if (sessions !== undefined && sessions.size > 0) return true
    const pending = pendingEntries.get(pendingKeyOf(ownerKey, requestId))
    return pending !== undefined && pending.size > 0
  }

  function recordedSessions(ownerKey, requestId) {
    if (typeof ownerKey !== 'string' || ownerKey === '' || typeof requestId !== 'string' || requestId === '') return []
    const sessions = durableSendIndex.get(ownerKey)?.get(requestId)
    const pending = pendingEntries.get(pendingKeyOf(ownerKey, requestId))
    if (sessions && pending) return [...new Set([...sessions, ...pending])]
    if (sessions) return [...sessions]
    return pending ? [...pending] : []
  }

  function resolveReissuedRpcId(ownerKey, requestId) {
    const map = typeof ownerKey === 'string' && ownerKey !== '' ? durableReissuedRpcIds.get(ownerKey) : undefined
    if (map === undefined) return requestId
    let current = requestId
    const seen = new Set()
    while (current !== undefined && !seen.has(current)) {
      seen.add(current)
      const next = map.get(current)
      if (next === undefined) break
      current = next
    }
    return current
  }

  function collectReissuedSourceIds(ownerKey, rpcId) {
    const ids = []
    if (typeof rpcId !== 'string' || rpcId === '') return ids
    const map = typeof ownerKey === 'string' && ownerKey !== '' ? durableReissuedRpcIds.get(ownerKey) : undefined
    const reverse = new Map()
    if (map !== undefined) {
      for (const [from, to] of map) {
        if (typeof from === 'string' && from !== '' && typeof to === 'string' && to !== '') reverse.set(to, from)
      }
    }
    const seen = new Set()
    let current = rpcId
    while (typeof current === 'string' && current !== '' && !seen.has(current)) {
      seen.add(current)
      ids.push(current)
      current = reverse.get(current)
    }
    return ids
  }

  async function flush() {
    if (loadPromise) await loadPromise.catch(() => {})
    await writeChain
  }

  function dispose() {
    disposed = true
    durableSendIndex.clear()
    durableReissuedRpcIds.clear()
    pendingEntries.clear()
    entryRing.length = 0
  }

  return {
    path: filePath,
    ensureLoaded,
    isHealthy: () => healthy,
    hasRecorded,
    recordedSessions,
    resolveReissuedRpcId,
    collectReissuedSourceIds,
    recordSendAttempt,
    flush,
    dispose,
  }
}

export function oneLine(text, limit = TITLE_MAX) {
  return headOf(String(text ?? '').trim().replace(/\s+/g, ' '), limit)
}

function toBlockArrayContent(raw) {
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string' && raw !== '') return [{ type: 'text', text: raw }]
  return []
}

export function summarizeRecentSessionContext(events, { maxTurns = 10, maxChars = FALLBACK_SUMMARY_MAX_CHARS, label = 'your own chat' } = {}) {
  if (!Array.isArray(events) || events.length === 0) return ''
  const normalized = events
    .filter(event => event && typeof event === 'object')
    .map((event) => {
      if (event.type === 'user/message') {
        const blocks = toBlockArrayContent(event.data?.message?.content ?? event.data?.content)
        return {
          ...event,
          data: {
            ...(event.data ?? {}),
            content: blocks,
            ...(event.data?.message ? { message: { ...event.data.message, content: blocks } } : {}),
          },
        }
      }
      if (event.type === 'assistant/message') {
        const blocks = toBlockArrayContent(event.data?.message?.content ?? event.data?.content)
        return {
          ...event,
          data: {
            ...(event.data ?? {}),
            message: { ...(event.data?.message ?? {}), content: blocks },
          },
        }
      }
      return event
    })
  return buildFallbackContext({
    events: normalized,
    label,
    maxChars,
    maxItems: maxTurns,
    sourceKind: BOTS_SOURCE_KIND,
    handoffAck: HANDOFF_ACK,
  })
}

export function extractLastReply(events) {
  if (!Array.isArray(events) || events.length === 0) return ''
  const lastStart = events.findLastIndex(e => e?.type === 'turn/start')
  const slice = lastStart === -1 ? events : events.slice(lastStart)
  return slice
    .filter(e => e?.type === 'assistant/message')
    .map(e => textOf(e.data?.message?.content ?? e.data?.content ?? []).trim())
    .filter(Boolean)
    .join('\n\n')
    .trim()
}

export function extractContextOccupancy(events, contextWindow) {
  if (!Array.isArray(events) || events.length === 0) {
    return { ratio: undefined, ownEvents: 0, hasCompletedTurn: false }
  }
  let hasCompletedTurn = false
  let lastUsage
  for (const ev of events) {
    if (ev?.type === 'turn/end') hasCompletedTurn = true
    if (ev?.type === 'assistant/message' || ev?.type === 'turn/end') {
      const u = ev.data?.usage ?? ev.data?.message?.usage
      if (u && typeof u === 'object') lastUsage = u
    }
  }
  let ratio
  if (lastUsage && typeof contextWindow === 'number' && contextWindow > 0) {
    const inputTokens = Number(lastUsage.inputTokens ?? lastUsage.promptTokens ?? 0)
    const cacheRead = Number(lastUsage.cacheReadInputTokens ?? lastUsage.cachedTokens ?? 0)
    const cacheWrite = Number(lastUsage.cacheCreationInputTokens ?? 0)
    const total = Number.isFinite(lastUsage.totalContextTokens)
      ? lastUsage.totalContextTokens
      : (inputTokens + cacheRead + cacheWrite)
    if (Number.isFinite(total) && total >= 0) {
      ratio = total / contextWindow
    }
  }
  return { ratio, ownEvents: events.length, hasCompletedTurn }
}
