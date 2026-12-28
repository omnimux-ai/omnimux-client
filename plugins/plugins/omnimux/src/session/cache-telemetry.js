/**
 * Prompt cache hit telemetry consumer for DSH `assistant/message` session events.
 *
 * Uses DSH's disjoint TokenUsage contract:
 *   promptTokens = inputTokens + cacheReadTokens + cacheWriteTokens
 *   cacheHitRatio = promptTokens > 0 ? cacheReadTokens / promptTokens : null
 *
 * Logs numeric metrics and truncated session prefixes only — never prompt text,
 * message bodies, or secrets.
 */

export const MAX_TELEMETRY_SESSIONS = 64

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function sessionPrefix(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return 'unknown'
  const clean = sessionId.trim()
  return clean.length > 12 ? clean.slice(0, 12) : clean
}

function computeRatio(cacheReadTokens, promptTokens) {
  if (promptTokens <= 0) return null
  return Math.round((cacheReadTokens / promptTokens) * 10000) / 10000
}

function trimLru(map, limit) {
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

export function createCacheTelemetry({ maxSessions = MAX_TELEMETRY_SESSIONS, logger = null } = {}) {
  const sessions = new Map()
  const aggregate = {
    steps: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
  }

  function record(sessionId, usage, step = null) {
    if (!usage || typeof usage !== 'object') return null
    const inputTokens = num(usage.inputTokens)
    const cacheReadTokens = num(usage.cacheReadTokens)
    const cacheWriteTokens = num(usage.cacheWriteTokens)
    const outputTokens = num(usage.outputTokens)
    const promptTokens = inputTokens + cacheReadTokens + cacheWriteTokens
    if (promptTokens === 0 && outputTokens === 0) return null

    const key = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : 'unknown'
    let rec = sessions.get(key)
    if (rec) {
      sessions.delete(key)
    } else {
      rec = { steps: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 }
    }
    rec.steps += 1
    rec.inputTokens += inputTokens
    rec.cacheReadTokens += cacheReadTokens
    rec.cacheWriteTokens += cacheWriteTokens
    rec.outputTokens += outputTokens
    sessions.set(key, rec)
    trimLru(sessions, maxSessions)

    aggregate.steps += 1
    aggregate.inputTokens += inputTokens
    aggregate.cacheReadTokens += cacheReadTokens
    aggregate.cacheWriteTokens += cacheWriteTokens
    aggregate.outputTokens += outputTokens

    const stepRatio = computeRatio(cacheReadTokens, promptTokens)
    logger?.debug?.('omnimux: prompt cache telemetry', {
      sessionPrefix: sessionPrefix(key),
      ...(typeof step === 'number' ? { step } : {}),
      inputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens,
      cacheHitRatio: stepRatio,
    })
    return stepRatio
  }

  function snapshotOf(rec) {
    const promptTokens = rec.inputTokens + rec.cacheReadTokens + rec.cacheWriteTokens
    return {
      ...rec,
      promptTokens,
      cacheHitRatio: computeRatio(rec.cacheReadTokens, promptTokens),
    }
  }

  return Object.freeze({
    record,
    getSessionStats(sessionId) {
      const rec = sessions.get(sessionId)
      return rec ? snapshotOf(rec) : null
    },
    getAggregateStats() {
      return snapshotOf(aggregate)
    },
    clearSession(sessionId) {
      sessions.delete(sessionId)
    },
    sessionCount() {
      return sessions.size
    },
  })
}

function usageFromAssistantEvent(event) {
  const direct = event?.data?.usage ?? event?.usage
  if (direct && typeof direct === 'object') return direct
  const stream = event?.data?.stream
  if (!Array.isArray(stream)) return undefined
  for (let i = stream.length - 1; i >= 0; i -= 1) {
    const entry = stream[i]
    if (entry?.type === 'chunk' && entry?.chunk?.type === 'usage' && entry.chunk.usage) {
      return entry.chunk.usage
    }
  }
  return undefined
}

/**
 * Subscribe cache telemetry to `session/event` (`assistant/message` + `session/disposed`)
 * without calling `ctx.provide(...)`.
 */
export function mountCacheTelemetry(ctx, options = {}) {
  const logger = options.logger ?? ctx?.logger
  const telemetry = createCacheTelemetry({ ...options, logger })
  const disposers = []

  if (typeof ctx?.on === 'function') {
    const offEvent = ctx.on('session/event', (session, event) => {
      if (event?.type !== 'assistant/message') return
      const usage = usageFromAssistantEvent(event)
      if (!usage) return
      const step = typeof event.step === 'number' ? event.step : event.data?.step
      telemetry.record(session?.id ?? session?.header?.id, usage, step)
    })
    if (typeof offEvent === 'function') disposers.push(offEvent)

    const offDisposed = ctx.on('session/disposed', (session) => {
      const sid = session?.id ?? session?.header?.id
      if (sid) telemetry.clearSession(sid)
    })
    if (typeof offDisposed === 'function') disposers.push(offDisposed)
  }

  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    for (const off of disposers.splice(0).reverse()) {
      try {
        off()
      } catch (err) {
        logger?.debug?.('omnimux: cache-telemetry dispose failed', { error: err?.message ?? String(err) })
      }
    }
  }
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'omnimux: prompt cache telemetry')
  }
  return Object.freeze({ ...telemetry, dispose })
}
