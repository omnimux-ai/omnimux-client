import { redactLogLine } from '../redact.js'

const TERMINAL_STATUSES = new Set([
  'completed',
  'failed',
  'cancelled',
  'uncertain',
  'needs_human_auth',
])

const STATUS_ALIASES = Object.freeze({
  published: 'completed',
  saved_to_platform_draft: 'completed',
  completed: 'completed',
  ok: 'completed',
  failed: 'failed',
  cancelled: 'cancelled',
  uncertain: 'uncertain',
  needs_human_auth: 'needs_human_auth',
  queued: 'running',
  preflight: 'running',
  inject: 'running',
  submitting: 'running',
  running: 'running',
})

function normalizeStatus(raw) {
  const s = String(raw || 'running').trim().toLowerCase()
  return STATUS_ALIASES[s] || 'running'
}

function clampPercent(raw, status) {
  if (status === 'completed') return 100
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
  return Math.max(0, Math.min(100, Math.round(raw)))
}

function cleanText(raw, fallback = '') {
  const str = typeof raw === 'string' ? raw.trim() : ''
  if (!str) return fallback
  return redactLogLine(str)
}

function toPublicTask(entry) {
  const { _seq: _ignored, ...rest } = entry
  return { ...rest }
}

/**
 * Bounded in-memory task progress bus with rate-limited SSE streaming
 * (evicts oldest stream per client when exceeding `maxStreamsPerClient`).
 */
export function createProgressHub({
  maxTasks = 50,
  maxStreamsPerClient = 2,
  heartbeatMs = 25_000,
  now = () => Date.now(),
  logger = null,
} = {}) {
  const safeMaxTasks = Math.max(1, Math.trunc(Number(maxTasks) || 50))
  const safeMaxStreamsPerClient = Math.max(1, Math.trunc(Number(maxStreamsPerClient) || 2))
  const safeHeartbeatMs = Math.max(0, Math.trunc(Number(heartbeatMs) || 0))
  const tasks = new Map()
  const subscribers = new Set()
  let seqCounter = 0
  let terminalSeq = 0
  const hubEpoch = Math.random().toString(36).slice(2, 10)
  let heartbeatTimer = null
  let disposed = false

  function formatSnapshotFrame() {
    return `event: snapshot\ndata: ${JSON.stringify({ tasks: list(), progressSeq: seqCounter, terminalSeq, hubEpoch })}\n\n`
  }

  function sortEntries(list) {
    return [...list].sort((a, b) => {
      const aActive = TERMINAL_STATUSES.has(a.status) ? 1 : 0
      const bActive = TERMINAL_STATUSES.has(b.status) ? 1 : 0
      if (aActive !== bActive) return aActive - bActive
      return b._seq - a._seq
    })
  }

  function makeSpaceForNewTask(incomingIsTerminal) {
    if (tasks.size < safeMaxTasks) return true
    const terminalCandidates = [...tasks.values()]
      .filter((item) => TERMINAL_STATUSES.has(item.status))
      .sort((a, b) => a._seq - b._seq)
    if (terminalCandidates.length > 0) {
      for (const item of terminalCandidates) {
        if (tasks.size < safeMaxTasks) break
        tasks.delete(item.id)
      }
      return tasks.size < safeMaxTasks
    }
    if (incomingIsTerminal) {
      return false
    }
    const oldestActive = [...tasks.values()].sort((a, b) => a._seq - b._seq)[0]
    if (oldestActive) {
      tasks.delete(oldestActive.id)
    }
    return tasks.size < safeMaxTasks
  }

  function list({ activeOnly = false } = {}) {
    const items = sortEntries(tasks.values())
      .filter((t) => !activeOnly || !TERMINAL_STATUSES.has(t.status))
      .map(toPublicTask)
    return items
  }

  function detachSubscriber(sub, { closeStream = false } = {}) {
    if (!subscribers.has(sub)) return
    subscribers.delete(sub)
    if (typeof sub.offClose === 'function') sub.offClose()
    if (typeof sub.offDrain === 'function') sub.offDrain()
    if (closeStream) {
      try {
        if (!sub.res.writableEnded && !sub.res.destroyed) {
          sub.res.end()
        }
      } catch (err) {
        logger?.warn?.('omnimux-social: progress stream close warning', {
          error: redactLogLine(err instanceof Error ? err.message : String(err)),
        })
      }
    }
    if (subscribers.size === 0 && heartbeatTimer) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
  }

  function armDrainListener(sub) {
    if (sub.offDrain || typeof sub.res.once !== 'function') return
    const onDrain = () => {
      sub.offDrain = null
      sub.draining = false
      if (!subscribers.has(sub) || sub.res.writableEnded || sub.res.destroyed) return
      if (sub.needsSnapshot) {
        sub.needsSnapshot = false
        writeToSubscriber(sub, formatSnapshotFrame())
      }
    }
    sub.res.once('drain', onDrain)
    sub.offDrain = () => {
      sub.res.off?.('drain', onDrain)
      sub.res.removeListener?.('drain', onDrain)
      sub.offDrain = null
    }
  }

  function writeToSubscriber(sub, chunk, { markSnapshotOnBackpressure = false } = {}) {
    try {
      if (sub.res.writableEnded || sub.res.destroyed) {
        detachSubscriber(sub)
        return false
      }
      if (sub.draining) {
        if (markSnapshotOnBackpressure) sub.needsSnapshot = true
        return false
      }
      const ok = sub.res.write(chunk)
      if (ok === false) {
        sub.draining = true
        armDrainListener(sub)
      }
      return true
    } catch (err) {
      logger?.warn?.('omnimux-social: progress stream write failed; dropping client', {
        error: redactLogLine(err instanceof Error ? err.message : String(err)),
      })
      detachSubscriber(sub, { closeStream: true })
      return false
    }
  }

  function writeChunk(chunk, opts = {}) {
    if (subscribers.size === 0) return
    for (const sub of [...subscribers]) {
      writeToSubscriber(sub, chunk, opts)
    }
  }

  function ensureHeartbeat() {
    if (disposed || safeHeartbeatMs <= 0 || heartbeatTimer || subscribers.size === 0) return
    heartbeatTimer = setInterval(() => {
      if (disposed || subscribers.size === 0) {
        clearInterval(heartbeatTimer)
        heartbeatTimer = null
        return
      }
      writeChunk(': keepalive\n\n')
    }, safeHeartbeatMs)
    if (typeof heartbeatTimer.unref === 'function') {
      heartbeatTimer.unref()
    }
  }

  function upsert(input = {}) {
    if (disposed) return null
    const id = typeof input.id === 'string' ? input.id.trim() : ''
    if (!id) return null
    const prev = tasks.get(id) || null
    const status = normalizeStatus(input.status ?? prev?.status ?? 'running')
    const nowIso = new Date(now()).toISOString()
    seqCounter += 1
    const next = {
      id,
      kind: String(input.kind || prev?.kind || 'general').trim() || 'general',
      label: cleanText(input.label, prev?.label || id),
      status,
      phase: typeof input.phase === 'string' ? input.phase.trim() : (prev?.phase || ''),
      percent: clampPercent(input.percent !== undefined ? input.percent : prev?.percent, status),
      detail: cleanText(input.detail, ''),
      ...(input.platform || prev?.platform ? { platform: input.platform || prev.platform } : {}),
      ...(input.accountId || prev?.accountId ? { accountId: input.accountId || prev.accountId } : {}),
      ...(input.recordId || prev?.recordId ? { recordId: input.recordId || prev.recordId } : {}),
      ...(input.taskId || prev?.taskId ? { taskId: input.taskId || prev.taskId } : {}),
      createdAt: prev?.createdAt || nowIso,
      updatedAt: nowIso,
      _seq: seqCounter,
    }
    const isTerminal = TERMINAL_STATUSES.has(status)
    if (prev || makeSpaceForNewTask(isTerminal)) {
      tasks.set(id, next)
    }
    if (isTerminal) {
      terminalSeq += 1
    }
    const pub = toPublicTask(next)
    writeChunk(`event: task_update\ndata: ${JSON.stringify({ task: pub, progressSeq: seqCounter, terminalSeq, hubEpoch })}\n\n`, {
      markSnapshotOnBackpressure: true,
    })
    return pub
  }

  function clearCompleted() {
    let clearedCount = 0
    for (const [id, task] of tasks.entries()) {
      if (TERMINAL_STATUSES.has(task.status)) {
        tasks.delete(id)
        clearedCount += 1
      }
    }
    const snapshot = list()
    if (clearedCount > 0) {
      seqCounter += 1
      writeChunk(formatSnapshotFrame(), {
        markSnapshotOnBackpressure: true,
      })
    }
    return { clearedCount, tasks: snapshot, progressSeq: seqCounter, terminalSeq, hubEpoch }
  }

  function subscribe(res, { clientId = 'default' } = {}) {
    if (!res || typeof res.write !== 'function') {
      return () => {}
    }
    if (disposed) {
      try {
        if (!res.writableEnded) res.end()
      } catch (err) {
        logger?.warn?.('omnimux-social: progress stream close during shutdown failed', {
          error: redactLogLine(err instanceof Error ? err.message : String(err)),
        })
      }
      return () => {}
    }
    const cleanClient = String(clientId || 'default').trim().slice(0, 64) || 'default'
    const sameClient = [...subscribers].filter((s) => s.clientId === cleanClient)
    while (sameClient.length >= safeMaxStreamsPerClient) {
      const oldest = sameClient.shift()
      if (oldest) {
        detachSubscriber(oldest, { closeStream: true })
      }
    }

    const sub = {
      clientId: cleanClient,
      res,
      createdAt: now(),
      draining: false,
      needsSnapshot: false,
      offClose: null,
      offDrain: null,
    }
    const handleClose = () => detachSubscriber(sub)
    if (typeof res.on === 'function') {
      res.on('close', handleClose)
      res.on('error', handleClose)
      sub.offClose = () => {
        res.off?.('close', handleClose)
        res.off?.('error', handleClose)
        res.removeListener?.('close', handleClose)
        res.removeListener?.('error', handleClose)
      }
    }

    subscribers.add(sub)
    ensureHeartbeat()

    try {
      res.writeHead?.(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      const wroteRetry = writeToSubscriber(sub, 'retry: 3000\n\n')
      if (wroteRetry && !sub.draining) {
        writeToSubscriber(sub, formatSnapshotFrame())
      } else if (subscribers.has(sub)) {
        sub.needsSnapshot = true
      }
    } catch (err) {
      logger?.warn?.('omnimux-social: progress stream init write failed', {
        error: redactLogLine(err instanceof Error ? err.message : String(err)),
      })
      detachSubscriber(sub, { closeStream: true })
    }

    return () => detachSubscriber(sub, { closeStream: true })
  }

  function getStats() {
    let activeTasks = 0
    for (const t of tasks.values()) {
      if (!TERMINAL_STATUSES.has(t.status)) activeTasks += 1
    }
    return {
      totalTasks: tasks.size,
      activeTasks,
      subscriberCount: subscribers.size,
      maxTasks: safeMaxTasks,
      maxStreamsPerClient: safeMaxStreamsPerClient,
      progressSeq: seqCounter,
      terminalSeq,
      hubEpoch,
    }
  }

  function dispose() {
    disposed = true
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
    for (const sub of [...subscribers]) {
      detachSubscriber(sub, { closeStream: true })
    }
  }

  return {
    upsert,
    list,
    clearCompleted,
    subscribe,
    getStats,
    dispose,
  }
}
