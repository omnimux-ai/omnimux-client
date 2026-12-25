import { sliceSafe } from './delivery.js'
import { recentStoppedWorksFromDb } from './handoffs-work.js'
import { historyEntry } from './parts.js'
import { BotError } from './state.js'

export const TERMINAL_WORK_STATUSES = new Set(['done', 'failed', 'stopped'])

/** Extract finite millisecond timestamp from a session event record. */
export function eventTimeMs(ev) {
  const raw = ev?.ts ?? ev?.time
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  return Date.parse(String(raw ?? '')) || 0
}

/** Collapse markup and sentinel tokens into a concise single-line activity preview. */
export function cleanPreviewText(raw) {
  const collapsed = String(raw ?? '')
    .replace(/<[^>]{1,120}>/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  if (!collapsed || collapsed === '[PASS]' || collapsed === '[Stopped]' || collapsed === '[SILENT]') {
    return ''
  }
  return collapsed.length > 80 ? `${sliceSafe(collapsed, 77)}...` : collapsed
}

/** Build Bot runtime snapshot and live activity aggregators over host state and services. */
export function createRuntimeSnapshot(ctx, { getState, getOwned, isQuarantined, getRoomRelay, services }) {
  function readInMemoryActivity(sessionId) {
    if (!sessionId) return { preview: '', at: 0 }
    const sess = ctx.sessions?.get?.(sessionId) ?? ctx.agents?.get?.(sessionId)?.session
    if (!sess) return { preview: '', at: 0 }
    const events = Array.isArray(sess.events) ? sess.events : []
    let preview = ''
    let at = Number(sess.updatedAt ?? sess.lastActivityAt ?? 0) || 0
    for (let idx = events.length - 1; idx >= 0; idx -= 1) {
      const ev = events[idx]
      const ts = eventTimeMs(ev)
      if (ts > at) at = ts
      if (!preview) {
        const entry = historyEntry(ev, false)
        if (entry?.text) {
          const cleaned = cleanPreviewText(entry.text)
          if (cleaned) preview = cleaned
        }
      }
      if (preview && at > 0) break
    }
    return { preview, at }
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
        const info = readInMemoryActivity(sid)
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

  return {
    snapshot,
    buildBotActivity,
    readInMemoryActivity,
    isSessionRunning,
  }
}
