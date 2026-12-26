import { createHash } from 'node:crypto'
import { AUTOMATION_LIMITS } from '../constants.js'
import { SocialError } from '../errors.js'

export const DEFAULT_MISSED_GRACE_MINUTES = 60
const DEFAULT_POLL_SLICE_MS = Math.min(30_000, AUTOMATION_LIMITS.MAX_TIMER_SLICE_MS)

/**
 * Deterministic positive jitter in `[0, +jitterMinutes]` derived from `sha256(taskId)`.
 * Never yields a negative offset so tasks never execute earlier than their scheduled time.
 * @param {string} taskId
 * @param {number} jitterMinutes
 * @returns {number}
 */
export function computeDeterministicJitterMs(taskId, jitterMinutes) {
  const maxMin = Number(jitterMinutes)
  if (!Number.isFinite(maxMin) || maxMin <= 0) return 0
  const maxMs = Math.round(Math.min(60, maxMin) * 60_000)
  if (maxMs <= 0) return 0
  const digest = createHash('sha256').update(String(taskId || '')).digest()
  const uint = digest.readUInt32BE(0)
  return Math.floor((uint / 0x1_0000_0000) * (maxMs + 1))
}

function clampInt(val, min, max, fallback) {
  const num = Number(val)
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, Math.round(num)))
}

/**
 * Compute staggered task schedules with deterministic positive jitter.
 * @param {{ tasks: Array<object>, startAt: string | number | Date, staggerMinutes?: number, jitterMinutes?: number, missedGraceMinutes?: number }} input
 */
export function buildTaskSchedules({
  tasks = [],
  startAt,
  staggerMinutes = 0,
  jitterMinutes = 0,
  missedGraceMinutes = DEFAULT_MISSED_GRACE_MINUTES,
}) {
  const baseMs = typeof startAt === 'number' ? startAt : Date.parse(String(startAt || ''))
  if (!Number.isFinite(baseMs)) {
    throw new SocialError('invalid-input', 'Invalid schedule start time')
  }
  const stagger = clampInt(staggerMinutes, 0, 240, 0)
  const jitter = clampInt(jitterMinutes, 0, 60, 0)
  const grace = clampInt(missedGraceMinutes, 1, 1440, DEFAULT_MISSED_GRACE_MINUTES)
  return tasks.map((task, idx) => {
    const scheduledMs = baseMs + idx * stagger * 60_000
    const jitterMs = computeDeterministicJitterMs(task.id, jitter)
    const effectiveMs = scheduledMs + jitterMs
    return {
      taskId: task.id,
      scheduledAt: new Date(scheduledMs).toISOString(),
      effectiveRunAt: new Date(effectiveMs).toISOString(),
      staggerMinutes: stagger,
      jitterMinutes: jitter,
      missedGraceMinutes: grace,
      jitterMs,
    }
  })
}

/**
 * Sliced-timer publish scheduler with missed-grace anti-stampede handling,
 * atomic `scheduled -> queued` claim, same-account auth circuit breaker,
 * and emergency pause / resume controls.
 */
export function createPublishScheduler({
  recordsStore,
  executeTask,
  notifier = null,
  logger = null,
  nowMs = () => Date.now(),
  maxTimerSliceMs = AUTOMATION_LIMITS.MAX_TIMER_SLICE_MS,
  pollIntervalMs = DEFAULT_POLL_SLICE_MS,
}) {
  const effectiveMaxSlice = Math.max(50, Math.min(AUTOMATION_LIMITS.MAX_TIMER_SLICE_MS, Number(maxTimerSliceMs) || AUTOMATION_LIMITS.MAX_TIMER_SLICE_MS))
  const effectivePoll = Math.max(50, Math.min(effectiveMaxSlice, Number(pollIntervalMs) || DEFAULT_POLL_SLICE_MS))
  let timer = null
  let started = false
  let disposed = false
  let ticking = false
  const runningTaskIds = new Set()
  const activeExecutions = new Set()

  function clearTimer() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  function scheduleNext(delayMs = effectivePoll) {
    if (disposed || !started) return
    clearTimer()
    const bounded = Math.max(20, Math.min(effectiveMaxSlice, Number.isFinite(delayMs) ? delayMs : effectivePoll))
    timer = setTimeout(() => {
      timer = null
      void tick().catch((err) => {
        logger?.warn?.('omnimux-social: publish scheduler tick warning', {
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }, bounded)
    timer.unref?.()
  }

  async function computeNextWakeDelayMs() {
    const records = await recordsStore.list({ status: 'scheduled' }).catch(() => [])
    const now = nowMs()
    let earliest = null
    for (const rec of records) {
      for (const task of rec.tasks || []) {
        if (task.status !== 'scheduled') continue
        const targetMs = Date.parse(task.effectiveRunAt || task.scheduledAt || '')
        if (!Number.isFinite(targetMs)) continue
        if (earliest === null || targetMs < earliest) earliest = targetMs
      }
    }
    if (earliest === null) return effectivePoll
    return Math.max(20, Math.min(effectiveMaxSlice, earliest - now))
  }

  async function tick() {
    if (disposed || ticking) return { due: 0, missed: 0 }
    ticking = true
    let dueCount = 0
    let missedCount = 0
    try {
      const records = await recordsStore.list({ status: 'scheduled' })
      const now = nowMs()
      for (const rec of records) {
        if (disposed) break
        for (const task of rec.tasks || []) {
          if (disposed) break
          if (task.status !== 'scheduled') continue
          if (runningTaskIds.has(task.id)) continue
          const targetMs = Date.parse(task.effectiveRunAt || task.scheduledAt || '')
          if (!Number.isFinite(targetMs)) continue
          const graceMin = clampInt(task.missedGraceMinutes, 1, 1440, DEFAULT_MISSED_GRACE_MINUTES)
          const graceMs = graceMin * 60_000

          if (now - targetMs > graceMs) {
            let markedMissed = false
            await recordsStore.updateTask(rec.id, task.id, (prev) => {
              if (prev.status !== 'scheduled') return {}
              markedMissed = true
              return {
                status: 'missed',
                reasonCode: 'schedule_missed_grace',
                progress: null,
                message: `Scheduled run missed its ${graceMin}-minute grace window; retry manually if still needed.`,
                historyDetail: 'schedule_missed_grace',
              }
            }).catch((err) => {
              logger?.warn?.('omnimux-social: failed marking missed scheduled task', {
                recordId: rec.id,
                taskId: task.id,
                error: err instanceof Error ? err.message : String(err),
              })
            })
            if (markedMissed) {
              missedCount += 1
              void notifier?.notifyPublishOutcome?.({
                record: rec,
                task: { ...task, status: 'missed' },
                status: 'missed',
                reason: `Missed ${graceMin}m grace window`,
              })?.catch((err) => {
                logger?.warn?.('omnimux-social: missed-schedule notify warning', { error: err?.message })
              })
            }
            continue
          }

          if (now >= targetMs) {
            let claimed = false
            await recordsStore.updateTask(rec.id, task.id, (prev) => {
              if (prev.status !== 'scheduled') return {}
              claimed = true
              return {
                status: 'queued',
                reasonCode: null,
                message: 'Claimed by publish scheduler',
                historyDetail: 'scheduler_claimed',
              }
            }).catch((err) => {
              logger?.warn?.('omnimux-social: failed claiming scheduled task', {
                recordId: rec.id,
                taskId: task.id,
                error: err instanceof Error ? err.message : String(err),
              })
            })
            if (!claimed) continue
            if (disposed) {
              await recordsStore.updateTask(rec.id, task.id, (prev) => (
                prev.status === 'queued'
                  ? { status: 'scheduled', historyDetail: 'dispose_rollback_claim' }
                  : {}
              )).catch((rbErr) => {
                logger?.warn?.('omnimux-social: failed rolling back claim on dispose', { error: rbErr?.message })
              })
              break
            }
            dueCount += 1
            runningTaskIds.add(task.id)
            const execPromise = Promise.resolve()
              .then(() => executeTask({ recordId: rec.id, taskId: task.id, record: rec, task }))
              .catch(async (err) => {
                const msg = err instanceof Error ? err.message : String(err)
                logger?.warn?.('omnimux-social: scheduled executeTask failed', {
                  recordId: rec.id,
                  taskId: task.id,
                  error: msg,
                })
                await recordsStore.updateTask(rec.id, task.id, (prev) => (
                  prev.status === 'queued' || prev.status === 'preflight' || prev.status === 'inject'
                    ? { status: 'failed', reasonCode: 'schedule_exec_failed', message: msg, progress: null }
                    : {}
                )).catch((persistErr) => {
                  logger?.warn?.('omnimux-social: failed persisting scheduled task failure', {
                    recordId: rec.id,
                    taskId: task.id,
                    error: persistErr?.message,
                  })
                })
              })
              .finally(() => {
                runningTaskIds.delete(task.id)
                activeExecutions.delete(execPromise)
              })
            activeExecutions.add(execPromise)
            await execPromise
          }
        }
      }
      return { due: dueCount, missed: missedCount }
    } finally {
      ticking = false
      if (started && !disposed) {
        const nextDelay = await computeNextWakeDelayMs()
        scheduleNext(nextDelay)
      }
    }
  }

  async function tripAccountScheduleBreaker(accountId, reason = 'needs_human_auth') {
    if (!accountId) return { pausedCount: 0, taskIds: [] }
    const records = await recordsStore.list({ status: 'scheduled', accountId })
    const pausedTaskIds = []
    for (const rec of records) {
      for (const task of rec.tasks || []) {
        if (task.accountId !== accountId || task.status !== 'scheduled') continue
        let paused = false
        await recordsStore.updateTask(rec.id, task.id, (prev) => {
          if (prev.status !== 'scheduled') return {}
          paused = true
          return {
            status: 'paused_schedule',
            reasonCode: 'auth_circuit_breaker',
            progress: null,
            message: `Paused automatically after account hit ${reason}; re-authenticate and resume when ready.`,
            historyDetail: 'auth_circuit_breaker',
          }
        })
        if (paused) pausedTaskIds.push(task.id)
      }
    }
    if (pausedTaskIds.length > 0) {
      logger?.warn?.('omnimux-social: account schedule breaker paused remaining tasks', {
        accountId,
        pausedCount: pausedTaskIds.length,
        reason,
      })
    }
    return { pausedCount: pausedTaskIds.length, taskIds: pausedTaskIds }
  }

  async function emergencyPause({ recordId, accountId, reason = 'emergency_pause', confirm, caller = 'agent', assertAllowedAccounts = null } = {}) {
    const isGlobal = !recordId && !accountId
    if ((caller === 'agent' || isGlobal) && confirm !== true) {
      throw new SocialError('confirmation-required', 'Emergency pausing scheduled tasks requires explicit confirm: true')
    }
    const records = recordId
      ? [await recordsStore.getById(recordId)].filter(Boolean)
      : await recordsStore.list({ status: 'scheduled', accountId })
    const affectedTasks = []
    for (const rec of records) {
      for (const task of rec.tasks || []) {
        if (task.status !== 'scheduled') continue
        if (accountId && task.accountId !== accountId) continue
        affectedTasks.push({ rec, task })
      }
    }
    if (caller === 'agent' && typeof assertAllowedAccounts === 'function' && affectedTasks.length > 0) {
      await assertAllowedAccounts(affectedTasks.map((entry) => entry.task))
    }
    const pausedTaskIds = []
    for (const { rec, task } of affectedTasks) {
      let paused = false
      await recordsStore.updateTask(rec.id, task.id, (prev) => {
        if (prev.status !== 'scheduled') return {}
        paused = true
        return {
          status: 'paused_schedule',
          reasonCode: 'emergency_pause',
          progress: null,
          message: String(reason || 'Paused by operator').slice(0, 240),
          historyDetail: 'emergency_pause',
        }
      })
      if (paused) pausedTaskIds.push(task.id)
    }
    return { ok: true, pausedCount: pausedTaskIds.length, taskIds: pausedTaskIds }
  }

  async function resumePaused({ recordId, accountId, rescheduleFrom, staggerMinutes, jitterMinutes, caller = 'agent', assertAllowedAccounts = null } = {}) {
    const records = recordId
      ? [await recordsStore.getById(recordId)].filter(Boolean)
      : await recordsStore.list({ status: 'paused_schedule', accountId })
    const candidates = []
    for (const rec of records) {
      for (const task of rec.tasks || []) {
        if (task.status !== 'paused_schedule') continue
        if (accountId && task.accountId !== accountId) continue
        candidates.push({ rec, task })
      }
    }
    if (candidates.length === 0) return { ok: true, resumedCount: 0, taskIds: [] }
    if (caller === 'agent' && typeof assertAllowedAccounts === 'function') {
      await assertAllowedAccounts(candidates.map((entry) => entry.task))
    }

    let safeBaseMs = nowMs() + 60_000
    if (rescheduleFrom !== undefined && rescheduleFrom !== null && String(rescheduleFrom).trim() !== '') {
      const parsedBase = Date.parse(String(rescheduleFrom))
      if (!Number.isFinite(parsedBase)) {
        throw new SocialError('invalid-input', 'Invalid rescheduleFrom timestamp')
      }
      safeBaseMs = parsedBase
    }
    const resumedTaskIds = []
    for (let i = 0; i < candidates.length; i += 1) {
      const { rec, task } = candidates[i]
      const origTargetMs = Date.parse(task.effectiveRunAt || task.scheduledAt || '')
      const stillFuture = !rescheduleFrom && Number.isFinite(origTargetMs) && origTargetMs > nowMs()
      const stagger = clampInt(staggerMinutes ?? task.staggerMinutes ?? 5, 0, 240, 5)
      const jitter = clampInt(jitterMinutes ?? task.jitterMinutes ?? 0, 0, 60, 0)
      const nextScheduledMs = stillFuture ? Date.parse(task.scheduledAt) : safeBaseMs + i * stagger * 60_000
      const nextEffectiveMs = stillFuture ? origTargetMs : nextScheduledMs + computeDeterministicJitterMs(task.id, jitter)
      let resumed = false
      await recordsStore.updateTask(rec.id, task.id, (prev) => {
        if (prev.status !== 'paused_schedule') return {}
        resumed = true
        return {
          status: 'scheduled',
          scheduledAt: new Date(nextScheduledMs).toISOString(),
          effectiveRunAt: new Date(nextEffectiveMs).toISOString(),
          reasonCode: null,
          message: 'Schedule resumed',
          historyDetail: 'schedule_resumed',
        }
      })
      if (resumed) resumedTaskIds.push(task.id)
    }
    if (started && !disposed) {
      const delay = await computeNextWakeDelayMs()
      scheduleNext(delay)
    }
    return { ok: true, resumedCount: resumedTaskIds.length, taskIds: resumedTaskIds }
  }

  async function start() {
    if (started || disposed) return
    started = true
    await tick()
  }

  function nudge() {
    if (!started || disposed) return
    void computeNextWakeDelayMs().then((d) => scheduleNext(d)).catch((err) => {
      logger?.warn?.('omnimux-social: scheduler nudge warning', { error: err?.message })
    })
  }

  async function dispose({ waitMs = 1_000 } = {}) {
    disposed = true
    started = false
    clearTimer()
    if (activeExecutions.size > 0) {
      const pending = Promise.allSettled([...activeExecutions])
      if (waitMs > 0) {
        let timeoutId = null
        await Promise.race([
          pending,
          new Promise((resolve) => {
            timeoutId = setTimeout(resolve, waitMs)
            timeoutId.unref?.()
          }),
        ])
        if (timeoutId) clearTimeout(timeoutId)
      } else {
        await pending
      }
    }
  }

  return {
    start,
    tick,
    nudge,
    tripAccountScheduleBreaker,
    emergencyPause,
    resumePaused,
    dispose,
  }
}
