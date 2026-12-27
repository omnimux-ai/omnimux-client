import { createHash } from 'node:crypto'
import { BOTS_SOURCE_KIND, isContextOnlySource, sliceSafe } from './delivery.js'

const MAX_PERSISTED_ALERTS = 400
const MAX_REASON_CHARS = 600

export function sideChatFailureAlertId(botId, sessionId, failureKind, failureId) {
  const digest = createHash('sha256')
    .update(JSON.stringify([
      String(botId ?? ''),
      String(sessionId ?? ''),
      String(failureKind ?? ''),
      String(failureId ?? ''),
    ]))
    .digest('hex')
    .slice(0, 24)
  return `sidechatfail_${digest}`
}

export function pruneTimestampMap(map, maxEntries = MAX_PERSISTED_ALERTS) {
  if (!map || typeof map !== 'object') return {}
  const entries = Object.entries(map)
    .filter(([key, ts]) => typeof key === 'string' && key.length > 0 && Number.isFinite(ts) && ts >= 0)
  if (entries.length <= maxEntries) {
    return Object.fromEntries(entries)
  }
  entries.sort((a, b) => a[1] - b[1])
  return Object.fromEntries(entries.slice(entries.length - maxEntries))
}

function readEventTimestamp(event) {
  if (!event || typeof event !== 'object') return undefined
  const candidates = [
    event.time,
    event.data?.time,
    event.ts,
    event.timestamp,
    event.at,
    event.createdAt,
    event.data?.ts,
    event.data?.timestamp,
    event.data?.at,
  ]
  for (const val of candidates) {
    if (Number.isFinite(val) && val > 0) return val
  }
  return undefined
}

function hasNewerPromptAfterFailure(events, { occurredAt, failureTurn } = {}) {
  if (!Array.isArray(events) || events.length === 0) return false
  let seenFailureTurnEnd = false
  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    if (
      Number.isInteger(failureTurn)
      && event.type === 'turn/end'
      && event.data?.turn === failureTurn
    ) {
      seenFailureTurnEnd = true
      continue
    }
    if (event.type !== 'user/message') continue
    const src = event.data?.source ?? event.data?.message?.source
    if (src && isContextOnlySource(src)) continue
    if (seenFailureTurnEnd) return true
    const ts = readEventTimestamp(event)
    if (Number.isFinite(occurredAt) && occurredAt > 0 && ts !== undefined && ts > occurredAt) {
      return true
    }
  }
  return false
}

export function createSideChatFailureAlerter(ctx, {
  getState,
  commitState,
  runWithStateLock,
  botOf,
  ownerOf,
  isSessionRunning,
  readSessionEvidence,
  deliverPrompt,
  isUnavailable = () => false,
  isReadOnly = () => false,
  warn = () => {},
} = {}) {
  const inFlight = new Set()
  let disposed = false

  function evaluateSyncEligibility({ botId, sessionId, taskId, alertId }) {
    if (disposed || isUnavailable?.() || isReadOnly?.()) {
      return { eligible: false, skipReason: 'unavailable' }
    }
    if (getState?.()?.sideChatAlerts?.[alertId] !== undefined) {
      return { eligible: false, skipReason: 'duplicate' }
    }
    const bot = botOf?.(botId)
    if (!bot?.sessionId || bot.sessionId === sessionId) {
      return { eligible: false, skipReason: 'home_or_missing' }
    }
    if (ownerOf?.(bot.sessionId)?.blocked) {
      return { eligible: false, skipReason: 'home_blocked' }
    }
    if (taskId !== undefined) {
      const task = (bot.tasks ?? []).find(item => item.id === taskId)
      if (task && (task.status === 'done' || task.status === 'stopped')) {
        return { eligible: false, skipReason: 'settled_cleanly' }
      }
    }
    if (isSessionRunning?.(sessionId) === true) {
      return { eligible: false, skipReason: 'session_running' }
    }
    return { eligible: true, bot }
  }

  async function alertUnrecoveredFailure({
    botId,
    sessionId,
    taskId,
    taskTitle,
    workId,
    workRef,
    failureKind,
    failureId,
    failureTurn,
    reason,
    occurredAt = Date.now(),
  } = {}) {
    if (!botId || !sessionId) return { sent: false, skipReason: 'invalid' }
    const alertId = sideChatFailureAlertId(botId, sessionId, failureKind, failureId)
    if (inFlight.has(alertId)) return { sent: false, skipReason: 'in_flight' }

    const initial = evaluateSyncEligibility({ botId, sessionId, taskId, alertId })
    if (!initial.eligible) return { sent: false, skipReason: initial.skipReason }

    inFlight.add(alertId)
    try {
      if (typeof readSessionEvidence === 'function') {
        const evidence = await readSessionEvidence(ctx, sessionId).catch(() => undefined)
        if (evidence?.status === 'ok' && hasNewerPromptAfterFailure(evidence.events, { occurredAt, failureTurn })) {
          return { sent: false, skipReason: 'newer_prompt' }
        }
      }

      const recheck = evaluateSyncEligibility({ botId, sessionId, taskId, alertId })
      if (!recheck.eligible) return { sent: false, skipReason: recheck.skipReason }
      const targetSessionId = recheck.bot.sessionId

      const label = String(taskTitle || workRef || taskId || sessionId).trim()
      const refTag = workRef ? `#${workRef}` : (taskId || workId || '')
      const refSuffix = refTag ? ` (${refTag})` : ''
      const boundedReason = sliceSafe(String(reason ?? 'Stopped without recovery').replace(/\s+/g, ' ').trim(), MAX_REASON_CHARS)
        || 'Stopped without recovery'
      const text = [
        `[Background alert | "${label}"${refSuffix} stopped without recovery (${failureKind || 'failed'})]`,
        boundedReason,
        'Open the background task or inspect its status before retrying.',
      ].join('\n')

      let deliveredOk = false
      try {
        await deliverPrompt(ctx, {
          sessionId: targetSessionId,
          canSend: () => !disposed && !isUnavailable?.() && !isReadOnly?.()
            && botOf?.(botId)?.sessionId === targetSessionId,
          requestId: alertId,
          text,
          mode: 'queue',
          source: {
            kind: BOTS_SOURCE_KIND,
            form: 'relay',
            role: 'side-chat-failure-alert',
            botId,
            ...(taskId !== undefined ? { taskId } : {}),
            ...(workId !== undefined ? { workId } : {}),
            ...(failureKind !== undefined ? { failureKind } : {}),
          },
        })
        deliveredOk = true
      } catch (err) {
        if (err?.delivered === true) {
          deliveredOk = true
        } else {
          warn('omnimux-bots: side-chat failure alert delivery failed', err)
          return { sent: false, skipReason: 'delivery_failed', error: err }
        }
      }

      if (deliveredOk && typeof runWithStateLock === 'function' && typeof commitState === 'function') {
        await runWithStateLock(async () => {
          if (disposed || isUnavailable?.() || isReadOnly?.()) return
          const cur = getState?.()
          if (!cur || cur.sideChatAlerts?.[alertId] !== undefined) return
          const nextAlerts = pruneTimestampMap({ ...(cur.sideChatAlerts ?? {}), [alertId]: Date.now() }, MAX_PERSISTED_ALERTS)
          await commitState({ ...cur, sideChatAlerts: nextAlerts })
        }).catch(err => warn('omnimux-bots: failed to persist sideChatAlerts marker', err))
      }

      return { sent: true, alertId }
    } finally {
      inFlight.delete(alertId)
    }
  }

  function close() {
    disposed = true
    inFlight.clear()
  }

  return {
    alertUnrecoveredFailure,
    close,
  }
}
