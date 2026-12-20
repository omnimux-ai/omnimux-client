import { AUTOMATION_LIMITS } from '../constants.js'
import { SocialError } from '../errors.js'
import { computeNextRunAt } from './plan-store.js'
import { createSerializedQueue } from './store-utils.js'

const MIN_TIMER_DELAY_MS = 10

function isBatchAllFailed(run) {
  if (!run || run.dryRun) return false
  if (run.status === 'cancelled') return false
  const hasFailures = Number(run.failedTasks || 0) + Number(run.needsHumanAuthTasks || 0) > 0
  return Number(run.succeededTasks || 0) === 0 && hasFailures
}

function getScheduleSignature(plan) {
  const sched = plan.schedule || {}
  if (sched.type === 'once') {
    const ms = Date.parse(sched.runAt)
    return { type: 'once', nextMs: Number.isFinite(ms) ? ms : null }
  }
  const time = sched.time || '00:00'
  const [hh, mm] = time.split(':').map(Number)
  const minutesOfDay = (hh || 0) * 60 + (mm || 0)
  return {
    type: sched.type,
    minutesOfDay,
    timezone: sched.timezone || 'UTC',
    daysOfWeek: Array.isArray(sched.daysOfWeek) ? sched.daysOfWeek : null,
    dates: Array.isArray(sched.dates) ? sched.dates : null,
    nextMs: plan.nextRunAt ? Date.parse(plan.nextRunAt) : null,
  }
}

function schedulesOverlap(planA, planB, windowMinutes = 30) {
  const a = getScheduleSignature(planA)
  const b = getScheduleSignature(planB)
  if (a.type === 'once' || b.type === 'once') {
    if (a.nextMs && b.nextMs) {
      return Math.abs(a.nextMs - b.nextMs) <= windowMinutes * 60_000
    }
    return false
  }
  if (a.timezone === b.timezone && Math.abs(a.minutesOfDay - b.minutesOfDay) <= windowMinutes) {
    if (a.type === 'daily' || b.type === 'daily') return true
    if (a.type === 'weekly' && b.type === 'weekly') {
      return a.daysOfWeek.some((d) => b.daysOfWeek.includes(d))
    }
    if (a.type === 'custom_dates' && b.type === 'custom_dates') {
      return a.dates.some((d) => b.dates.includes(d))
    }
    return true
  }
  if (a.nextMs && b.nextMs) {
    return Math.abs(a.nextMs - b.nextMs) <= windowMinutes * 60_000
  }
  return false
}

/**
 * Self-built local scheduler for automation plans (independent of DSH ctx.schedule).
 * Uses sliced setTimeout timers, startup backlog reconciliation, crash-safe advance before dispatch,
 * and a 3-consecutive-all-failed-batch circuit breaker.
 */
export function createPlanScheduler({
  planStore,
  runExecutor,
  scriptRegistry,
  dictStore,
  accountsStore,
  logger,
  now = () => Date.now(),
  maxTimerSliceMs = AUTOMATION_LIMITS.MAX_TIMER_SLICE_MS,
  setTimer = (fn, ms) => {
    const t = setTimeout(fn, ms)
    t.unref?.()
    return t
  },
  clearTimer = (handle) => clearTimeout(handle),
} = {}) {
  if (!planStore || !runExecutor || !scriptRegistry) {
    throw new SocialError('invalid-input', 'createPlanScheduler requires planStore, runExecutor, and scriptRegistry')
  }

  const serializeTick = createSerializedQueue()
  let running = false
  let stopped = false
  let timerHandle = null
  let nextWakeAtMs = null

  const removeSettleListener = runExecutor.addSettleListener((finalRun) => handleRunSettled(finalRun))

  function clearScheduledTimer() {
    if (timerHandle !== null) {
      clearTimer(timerHandle)
      timerHandle = null
      nextWakeAtMs = null
    }
  }

  async function armNextTimer() {
    clearScheduledTimer()
    if (!running || stopped) return

    const plans = await planStore.list({ status: 'enabled' })
    if (!running || stopped) return
    let earliestMs = Infinity
    for (const plan of plans) {
      if (!plan.nextRunAt) continue
      const ms = Date.parse(plan.nextRunAt)
      if (Number.isFinite(ms) && ms < earliestMs) {
        earliestMs = ms
      }
    }
    if (!Number.isFinite(earliestMs)) {
      return
    }

    const delayMs = Math.min(maxTimerSliceMs, Math.max(MIN_TIMER_DELAY_MS, earliestMs - now()))
    nextWakeAtMs = now() + delayMs
    timerHandle = setTimer(() => {
      timerHandle = null
      nextWakeAtMs = null
      void onTimerWake()
    }, delayMs)
  }

  async function onTimerWake() {
    if (!running || stopped) return
    try {
      await dispatchDuePlans()
    } catch (err) {
      logger?.warn?.('omnimux-social: scheduler timer tick warning', {
        error: err instanceof Error ? err.message : String(err),
      })
    } finally {
      await armNextTimer()
    }
  }

  /**
   * Advance expired enabled plans on startup without replaying missed historical slots.
   */
  async function reconcileMissedSchedules() {
    const currentMs = now()
    const advancedIds = []
    const completedIds = []
    await planStore.mutateAll((plans) =>
      plans.map((plan) => {
        if (plan.status !== 'enabled') return plan
        const dueMs = plan.nextRunAt ? Date.parse(plan.nextRunAt) : 0
        if (Number.isFinite(dueMs) && dueMs > currentMs) return plan
        const nextRunAt = computeNextRunAt(plan.schedule, currentMs)
        if (!nextRunAt) {
          completedIds.push(plan.id)
          return {
            ...plan,
            status: 'completed',
            nextRunAt: null,
            updatedAt: new Date(currentMs).toISOString(),
          }
        }
        advancedIds.push(plan.id)
        return {
          ...plan,
          nextRunAt,
          updatedAt: new Date(currentMs).toISOString(),
        }
      }),
    )
    return { advancedIds, completedIds }
  }

  /**
   * Trigger all enabled plans whose nextRunAt <= now, persisting the next slot before dispatch.
   */
  async function dispatchDuePlans({ waitForCompletion = false } = {}) {
    return serializeTick(async () => {
      if (stopped) return { triggered: [] }
      const currentMs = now()
      const enabledPlans = await planStore.list({ status: 'enabled' })
      const duePlans = enabledPlans
        .filter((p) => p.nextRunAt && Date.parse(p.nextRunAt) <= currentMs)
        .sort((a, b) => Date.parse(a.nextRunAt) - Date.parse(b.nextRunAt))

      const triggered = []
      for (const plan of duePlans) {
        const slotIso = plan.nextRunAt
        const slotMs = Date.parse(slotIso)
        const baseAdvanceMs = Math.max(currentMs, Number.isFinite(slotMs) ? slotMs : currentMs)
        const followingNextRunAt =
          plan.schedule.type === 'once' ? null : computeNextRunAt(plan.schedule, baseAdvanceMs)

        // Persist the advanced schedule slot BEFORE spawning execution to guarantee no duplicate fire across restarts.
        await planStore.update(plan.id, {
          lastRunAt: new Date(currentMs).toISOString(),
          nextRunAt: followingNextRunAt,
          status: followingNextRunAt ? 'enabled' : 'completed',
        })

        try {
          const dispatched = await runExecutor.enqueueBatch({
            planId: plan.id,
            scriptId: plan.scriptId,
            accountIds: plan.accountIds,
            params: plan.params,
            trigger: 'schedule',
            caller: 'automation',
            stagger: plan.stagger,
            retryPolicy: plan.retryPolicy,
            idempotencyKey: `plan:${plan.id}:slot:${slotIso}`,
            waitForCompletion,
          })
          await planStore.update(plan.id, { lastRunId: dispatched.run.id })
          triggered.push({ planId: plan.id, runId: dispatched.run.id, slotIso })
        } catch (err) {
          logger?.warn?.('omnimux-social: failed to enqueue due automation plan', {
            planId: plan.id,
            slotIso,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }
      return { triggered }
    })
  }

  /**
   * 3-strike all-failed-batch circuit breaker for scheduled runs.
   */
  async function handleRunSettled(run) {
    if (!run || !run.planId || run.trigger !== 'schedule' || run.dryRun) return null
    let updatedPlan = null
    try {
      updatedPlan = await planStore.update(run.planId, (cur) => {
        if (isBatchAllFailed(run)) {
          const nextFailures = Number(cur.consecutiveAllFailedBatches || 0) + 1
          const threshold = Number(cur.circuitBreakerThreshold || AUTOMATION_LIMITS.DEFAULT_CIRCUIT_BREAKER_THRESHOLD)
          if (nextFailures >= threshold && cur.status === 'enabled') {
            return {
              consecutiveAllFailedBatches: nextFailures,
              status: 'paused',
              nextRunAt: null,
              pausedReason: `连续 ${nextFailures} 次整批执行失败，已触发自动熔断暂停，请排查设备或风控状态后手动恢复`,
            }
          }
          return { consecutiveAllFailedBatches: nextFailures }
        }
        if (Number(run.succeededTasks || 0) > 0 && cur.consecutiveAllFailedBatches !== 0) {
          return { consecutiveAllFailedBatches: 0 }
        }
        return {}
      })
    } catch (err) {
      if (err?.code === 'not-found') return null
      logger?.warn?.('omnimux-social: handleRunSettled plan update warning', {
        planId: run.planId,
        runId: run.id,
        error: err instanceof Error ? err.message : String(err),
      })
      return null
    }
    if (updatedPlan?.status === 'paused') {
      await armNextTimer()
    }
    return updatedPlan
  }

  async function validatePlanScriptAndDicts(scriptId, params = {}, dictIds = []) {
    const script = scriptRegistry.get(scriptId)
    const validatedParams = script.validateParams(params)
    const idsToCheck = new Set(Array.isArray(dictIds) ? dictIds : [])
    if (validatedParams?.dictId) idsToCheck.add(validatedParams.dictId)
    if (dictStore && idsToCheck.size > 0) {
      for (const dictId of idsToCheck) {
        await dictStore.getById(dictId)
      }
    }
    return { script, validatedParams }
  }

  async function resolveDeviceIdsForAccounts(accountIds = []) {
    const map = new Map()
    if (!accountsStore) return map
    for (const accId of accountIds) {
      try {
        const acc = await accountsStore.getById(accId)
        if (acc?.deviceId) map.set(accId, acc.deviceId)
      } catch (err) {
        logger?.warn?.('omnimux-social: conflict detection account lookup warning', {
          accountId: accId,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    return map
  }

  /**
   * Detect overlapping enabled plans that share accounts or physical devices inside a time window.
   */
  async function detectConflicts(candidate = {}, { windowMinutes = 30 } = {}) {
    const enabledPlans = await planStore.list({ status: 'enabled' })
    const candAccSet = new Set(Array.isArray(candidate.accountIds) ? candidate.accountIds : [])
    const allAccountIds = new Set(candAccSet)
    for (const p of enabledPlans) {
      for (const accId of p.accountIds || []) allAccountIds.add(accId)
    }
    const accToDevice = await resolveDeviceIdsForAccounts([...allAccountIds])
    const candDeviceSet = new Set(
      [...candAccSet].map((id) => accToDevice.get(id)).filter(Boolean),
    )

    const candProbe = {
      schedule: candidate.schedule,
      nextRunAt: candidate.nextRunAt || (candidate.schedule ? computeNextRunAt(candidate.schedule, now()) : null),
    }

    const conflicts = []
    for (const existing of enabledPlans) {
      if (candidate.id && existing.id === candidate.id) continue
      const sharedAccountIds = (existing.accountIds || []).filter((id) => candAccSet.has(id))
      const sharedDeviceIds = [...new Set(
        (existing.accountIds || [])
          .map((id) => accToDevice.get(id))
          .filter((devId) => devId && candDeviceSet.has(devId)),
      )]
      if (sharedAccountIds.length === 0 && sharedDeviceIds.length === 0) continue
      if (schedulesOverlap(candProbe, existing, windowMinutes)) {
        conflicts.push({
          planId: existing.id,
          planName: existing.name,
          nextRunAt: existing.nextRunAt,
          sharedAccountIds,
          sharedDeviceIds,
          reason: `与启用计划「${existing.name}」时间窗口重叠，且存在共享账号/设备`,
        })
      }
    }
    return conflicts
  }

  async function createPlan(input = {}) {
    const { validatedParams } = await validatePlanScriptAndDicts(input.scriptId, input.params, input.dictIds)
    const plan = await planStore.create({
      ...input,
      params: validatedParams,
    })
    const conflicts = plan.status === 'enabled' ? await detectConflicts(plan) : []
    await armNextTimer()
    return { plan, conflicts }
  }

  async function updatePlan(planId, patch = {}) {
    const current = await planStore.getById(planId)
    const nextScriptId = patch.scriptId ?? current.scriptId
    const nextParams = patch.params !== undefined ? patch.params : current.params
    const nextDictIds = patch.dictIds !== undefined ? patch.dictIds : current.dictIds
    const { validatedParams } = await validatePlanScriptAndDicts(nextScriptId, nextParams, nextDictIds)

    const updated = await planStore.update(planId, (cur) => {
      const nextStatus = patch.status ?? cur.status
      const reEnabling = cur.status !== 'enabled' && nextStatus === 'enabled'
      return {
        ...patch,
        params: validatedParams,
        ...(reEnabling ? { consecutiveAllFailedBatches: 0, pausedReason: null } : {}),
      }
    })
    const conflicts = updated.status === 'enabled' ? await detectConflicts(updated) : []
    await armNextTimer()
    return { plan: updated, conflicts }
  }

  async function pausePlan(planId, reason = null) {
    const updated = await planStore.update(planId, {
      status: 'paused',
      nextRunAt: null,
      pausedReason: reason,
    })
    await armNextTimer()
    return updated
  }

  async function resumePlan(planId) {
    const updated = await planStore.update(planId, {
      status: 'enabled',
      consecutiveAllFailedBatches: 0,
      pausedReason: null,
    })
    await armNextTimer()
    return updated
  }

  async function deletePlan(planId) {
    const removed = await planStore.remove(planId)
    await armNextTimer()
    return removed
  }

  async function runPlanNow(
    planId,
    { dryRun = false, idempotencyKey, waitForCompletion = false, caller = 'automation', trigger = 'manual' } = {},
  ) {
    const plan = await planStore.getById(planId)
    return runExecutor.enqueueBatch({
      planId: plan.id,
      scriptId: plan.scriptId,
      accountIds: plan.accountIds,
      params: plan.params,
      trigger,
      caller,
      stagger: plan.stagger,
      retryPolicy: plan.retryPolicy,
      dryRun,
      idempotencyKey,
      waitForCompletion,
    })
  }

  async function start() {
    if (running) return { alreadyRunning: true }
    stopped = false
    running = true
    const reconciled = await reconcileMissedSchedules()
    await armNextTimer()
    return { started: true, reconciled }
  }

  async function stop() {
    stopped = true
    running = false
    clearScheduledTimer()
    removeSettleListener()
    // Wait for any in-flight tick dispatch to finish safely before unloading.
    await serializeTick(async () => undefined)
    return { stopped: true }
  }

  function getStatus() {
    return {
      running,
      stopped,
      nextWakeAt: nextWakeAtMs ? new Date(nextWakeAtMs).toISOString() : null,
      timerArmed: timerHandle !== null,
    }
  }

  return {
    start,
    stop,
    getStatus,
    reconcileMissedSchedules,
    dispatchDuePlans,
    armNextTimer,
    detectConflicts,
    createPlan,
    updatePlan,
    pausePlan,
    resumePlan,
    deletePlan,
    runPlanNow,
  }
}
