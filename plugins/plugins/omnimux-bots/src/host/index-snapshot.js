import { markdownPreviewText } from '../preview-text.js'
import { isNotFoundSessionError, readSessionHistoryPage } from './delivery.js'
import { recentStoppedWorksFromDb } from './handoffs-work.js'
import { historyEntry } from './parts.js'
import { isExplicitRoomStop } from './room-recovery.js'
import { BotError } from './state.js'

export const TERMINAL_WORK_STATUSES = new Set(['done', 'failed', 'stopped'])
const COLD_PREVIEW_CONCURRENCY = 3
const COLD_PREVIEW_TIMEOUT_MS = 5_000
const COLD_PREVIEW_RETRY_BACKOFF_MS = 30_000
const COLD_PREVIEW_MAX_MESSAGES = 20
const COLD_PREVIEW_DEBOUNCE_MS = 80
const COLD_PREVIEW_CACHE_LIMIT = 500
const INTERRUPTED_PREVIEW_TEXT = 'Interrupted by user'

/** Extract finite millisecond timestamp from a session event record. */
export function eventTimeMs(ev) {
  const raw = ev?.ts ?? ev?.time
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  return Date.parse(String(raw ?? '')) || 0
}

/** Collapse Markdown markup, HTML comments, and sentinel tokens into a single-line activity preview. */
export function cleanPreviewText(raw) {
  return markdownPreviewText(raw, 80)
}

function isInterruptedTurnEnd(ev) {
  if (ev?.type === 'turn/cancelled') return true
  if (ev?.type !== 'turn/end') return false
  const data = ev.data
  if (!data || typeof data !== 'object') return false
  if (data.aborted === true || data.cancelled === true) return true
  const rawReason = data.reason
  if (typeof rawReason === 'string') {
    const lower = rawReason.toLowerCase()
    return lower === 'cancelled' || lower === 'aborted' || lower === 'interrupted'
  }
  if (rawReason && typeof rawReason === 'object') {
    const kind = typeof rawReason.kind === 'string' ? rawReason.kind.toLowerCase() : ''
    if (kind === 'interrupted' || kind === 'cancelled') return true
    if (kind === 'aborted') {
      const inner = rawReason.reason
      if (inner?.reason === 'omnimux-bots/turn-interrupt') return false
      const innerKind = typeof inner?.kind === 'string' ? inner.kind.toLowerCase() : ''
      if (innerKind === 'disposed') return false
      return innerKind === '' || isExplicitRoomStop(innerKind)
    }
  }
  return false
}

/** Extract the latest human-readable preview and timestamp from a chronological event slice. */
export function extractPreviewFromEvents(events, baseAt = 0) {
  const list = Array.isArray(events) ? events : []
  let preview = ''
  let at = Number(baseAt) || 0
  for (let idx = list.length - 1; idx >= 0; idx -= 1) {
    const ev = list[idx]
    const ts = eventTimeMs(ev)
    if (ts > at) at = ts
    if (!preview) {
      if (isInterruptedTurnEnd(ev)) {
        preview = INTERRUPTED_PREVIEW_TEXT
      } else {
        const entry = historyEntry(ev, false)
        if (entry?.text) {
          const cleaned = cleanPreviewText(entry.text)
          if (cleaned) preview = cleaned
        }
      }
    }
    if (preview && at > 0) break
  }
  return { preview, at }
}

/** Build Bot runtime snapshot and live activity aggregators over host state and services. */
export function createRuntimeSnapshot(ctx, { getState, getOwned, isQuarantined, getRoomRelay, services, onActivityHydrated }) {
  const coldPreviewCache = new Map()
  const retryAfterBySession = new Map()
  const coldQueue = []
  const queuedIds = new Set()
  const inFlightIds = new Set()
  const lifetime = new AbortController()
  let activeReads = 0
  let notifyTimer
  let disposed = false

  function writeBoundedMap(map, key, value) {
    if (map.has(key)) map.delete(key)
    map.set(key, value)
    while (map.size > COLD_PREVIEW_CACHE_LIMIT) {
      const oldestKey = map.keys().next().value
      if (oldestKey === undefined) break
      map.delete(oldestKey)
    }
  }

  function writeCache(sessionId, entry) {
    writeBoundedMap(coldPreviewCache, sessionId, entry)
    retryAfterBySession.delete(sessionId)
  }

  function shouldHydrate(sessionId, now = Date.now()) {
    const cached = coldPreviewCache.get(sessionId)
    if (cached?.hydrated) return false
    if (cached?.live && cached.preview) return false
    const retryAfter = retryAfterBySession.get(sessionId) ?? 0
    if (retryAfter > now) return false
    return true
  }

  function scheduleHydratedNotify() {
    if (disposed || typeof onActivityHydrated !== 'function' || notifyTimer !== undefined) return
    notifyTimer = setTimeout(() => {
      notifyTimer = undefined
      if (!disposed) onActivityHydrated()
    }, COLD_PREVIEW_DEBOUNCE_MS)
    notifyTimer.unref?.()
  }

  function drainColdQueue() {
    if (disposed || typeof ctx.sessionController?.events !== 'function') return
    while (activeReads < COLD_PREVIEW_CONCURRENCY && coldQueue.length > 0) {
      const sessionId = coldQueue.shift()
      queuedIds.delete(sessionId)
      if (!sessionId || !shouldHydrate(sessionId) || inFlightIds.has(sessionId)) continue
      inFlightIds.add(sessionId)
      activeReads += 1
      const readSignal = typeof AbortSignal.any === 'function'
        ? AbortSignal.any([lifetime.signal, AbortSignal.timeout(COLD_PREVIEW_TIMEOUT_MS)])
        : lifetime.signal
      void readSessionHistoryPage(ctx.sessionController, sessionId, {
        signal: readSignal,
        maxMessages: COLD_PREVIEW_MAX_MESSAGES,
      }).then(
        page => {
          if (disposed) return
          const extracted = extractPreviewFromEvents(page?.events, 0)
          const existing = coldPreviewCache.get(sessionId)
          if (existing) {
            const keepExistingPreview = Boolean(existing.preview) && (
              (existing.live && existing.at === 0)
              || existing.at > extracted.at
            )
            const nextPreview = keepExistingPreview ? existing.preview : (extracted.preview || existing.preview)
            const nextAt = Math.max(existing.at, extracted.at)
            writeCache(sessionId, { preview: nextPreview, at: nextAt, hydrated: true, live: Boolean(existing.live) })
            if (nextPreview !== existing.preview || nextAt !== existing.at) scheduleHydratedNotify()
            return
          }
          writeCache(sessionId, { preview: extracted.preview, at: extracted.at, hydrated: true, live: false })
          if (extracted.preview || extracted.at > 0) scheduleHydratedNotify()
        },
        err => {
          if (disposed || lifetime.signal.aborted) return
          if (readSignal.aborted) {
            writeBoundedMap(retryAfterBySession, sessionId, Date.now() + COLD_PREVIEW_RETRY_BACKOFF_MS)
            ctx.logger?.warn?.('omnimux-bots: cold session preview read timed out', { sessionId })
            return
          }
          if (isNotFoundSessionError(err)) {
            writeCache(sessionId, { preview: '', at: 0, hydrated: true, live: false })
            return
          }
          ctx.logger?.warn?.('omnimux-bots: cold session preview read failed', { sessionId, code: err?.code ?? err?.message })
          writeCache(sessionId, { preview: '', at: 0, hydrated: true, live: false })
        },
      ).finally(() => {
        inFlightIds.delete(sessionId)
        activeReads -= 1
        drainColdQueue()
      })
    }
  }

  function enqueueColdHydration(sessionId) {
    if (disposed || !sessionId || typeof ctx.sessionController?.events !== 'function') return
    if (!shouldHydrate(sessionId) || queuedIds.has(sessionId) || inFlightIds.has(sessionId)) return
    queuedIds.add(sessionId)
    coldQueue.push(sessionId)
    drainColdQueue()
  }

  function recordSessionEvent(sessionId, event) {
    if (disposed || !sessionId || !event) return
    const ts = eventTimeMs(event)
    let nextPreview = ''
    if (isInterruptedTurnEnd(event)) {
      nextPreview = INTERRUPTED_PREVIEW_TEXT
    } else {
      const entry = historyEntry(event, false)
      if (entry?.text) nextPreview = cleanPreviewText(entry.text)
    }
    const prev = coldPreviewCache.get(sessionId)
    if (!nextPreview) {
      if (prev?.hydrated && ts > prev.at) {
        writeCache(sessionId, { ...prev, at: ts })
      }
      return
    }
    if (prev?.preview && ts > 0 && prev.at > ts) return
    const resolvedAt = Math.max(ts, prev?.at ?? 0)
    writeCache(sessionId, {
      preview: nextPreview,
      at: resolvedAt,
      hydrated: Boolean(prev?.hydrated),
      live: true,
    })
    if (nextPreview !== (prev?.preview ?? '') || resolvedAt > (prev?.at ?? 0)) {
      scheduleHydratedNotify()
    }
  }

  function readInMemoryActivity(sessionId) {
    if (!sessionId) return { preview: '', at: 0 }
    const sess = ctx.sessions?.get?.(sessionId) ?? ctx.agents?.get?.(sessionId)?.session
    if (!sess) return { preview: '', at: 0 }
    const baseAt = Number(sess.updatedAt ?? sess.lastActivityAt ?? 0) || 0
    return extractPreviewFromEvents(sess.events, baseAt)
  }

  function isSessionRunning(sessionId) {
    if (!sessionId) return false
    return ctx.agents?.get?.(sessionId)?.status === 'running'
  }

  function buildBotActivity(bots, { tasks, works, pausedWorks, approvals }) {
    const activity = {}
    for (const bot of bots) {
      let runningTaskCount = isSessionRunning(bot.sessionId) ? 1 : 0
      for (const task of tasks) {
        if (task.botId === bot.id && (task.status === 'running' || isSessionRunning(task.sessionId))) {
          runningTaskCount += 1
        }
      }
      let pendingApprovalCount = 0
      for (const approval of approvals) {
        if (approval.botId === bot.id) pendingApprovalCount += 1
      }
      for (const paused of pausedWorks) {
        if (paused.from === bot.id || paused.to === bot.id) pendingApprovalCount += 1
      }
      let waitingWorkCount = 0
      for (const work of works) {
        if ((work.to === bot.id || work.from === bot.id) && !TERMINAL_WORK_STATUSES.has(work.status)) {
          waitingWorkCount += 1
        }
      }
      let lastMessagePreview = ''
      let lastActivityAt = Number(bot.updatedAt ?? bot.createdAt ?? 0) || 0
      const sessionIds = [bot.sessionId, ...(bot.tasks ?? []).map(t => t.sessionId)]
      for (const sid of sessionIds) {
        if (!sid) continue
        let info = readInMemoryActivity(sid)
        if (!info.preview) {
          const cached = coldPreviewCache.get(sid)
          if (cached) {
            info = {
              preview: cached.preview,
              at: Math.max(info.at, cached.at),
            }
          }
          if (shouldHydrate(sid)) {
            enqueueColdHydration(sid)
          }
        }
        if (info.at > lastActivityAt) lastActivityAt = info.at
        if (!lastMessagePreview && info.preview) lastMessagePreview = info.preview
      }
      activity[bot.id] = {
        lastMessagePreview,
        lastActivityAt,
        runningTaskCount,
        pendingApprovalCount,
        waitingWorkCount,
      }
    }
    return activity
  }

  function snapshot() {
    if (isQuarantined()) throw new BotError('unavailable', 'Bot storage must be reopened.')
    const state = getState()
    const owned = getOwned()
    const { botTasks, handoffs, approvals, groups, scheduler, localAgents } = services
    const bots = structuredClone(Object.values(state.bots))
    const tasks = botTasks?.tasksView?.() ?? []
    const works = handoffs?.worksView?.() ?? []
    const recentStoppedWorks = recentStoppedWorksFromDb(scheduler?.coordDb)
    const pausedWorks = handoffs?.pausedWorksView?.() ?? []
    const approvalList = approvals?.approvalsView?.() ?? []
    return {
      revision: state.revision,
      bots,
      mainBotIds: [...(state.mainBotIds ?? [])],
      sections: structuredClone(state.sections ?? []),
      rooms: structuredClone(Object.values(state.rooms ?? {})),
      envProfiles: structuredClone(Object.values(state.envProfiles ?? {})),
      roomRows: groups?.roomRowsView?.() ?? [],
      relayFailures: getRoomRelay().view(),
      privateArchives: structuredClone(state.privateArchives ?? []),
      prefs: structuredClone(state.prefs ?? {}),
      ownedSessionIds: [...owned.keys()],
      blockedSessionIds: [...owned].filter(([sessionId, owner]) => owner.blocked || botTasks?.isStopPending(sessionId)).map(([sessionId]) => sessionId),
      readOnly: scheduler?.isReadOnly?.() ?? false,
      tasks,
      works,
      recentStoppedWorks,
      pausedWorks,
      waiting: handoffs?.waitingView?.() ?? {},
      approvals: approvalList,
      botActivity: buildBotActivity(bots, { tasks, works, pausedWorks, approvals: approvalList }),
      localAgents: localAgents?.snapshotView?.() ?? { builtIn: [], custom: [], profiles: [], retiredProfiles: [], dirs: [], refreshedAt: null },
    }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    if (notifyTimer !== undefined) {
      clearTimeout(notifyTimer)
      notifyTimer = undefined
    }
    coldQueue.length = 0
    queuedIds.clear()
    inFlightIds.clear()
    lifetime.abort()
  }

  return {
    snapshot,
    buildBotActivity,
    readInMemoryActivity,
    isSessionRunning,
    recordSessionEvent,
    dispose,
  }
}
