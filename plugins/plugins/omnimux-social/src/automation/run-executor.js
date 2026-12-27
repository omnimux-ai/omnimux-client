import { AUTOMATION_ERROR_CODES, AUTOMATION_LIMITS } from '../constants.js'
import { SocialError } from '../errors.js'
import { abortableSleep, normalizeUniqueIdList, randomIntInclusive } from './store-utils.js'

const RETRYABLE_ERROR_CODES = new Set([
  'wda-unavailable',
  'device-offline',
  'timeout',
  'transient-error',
  'runtime-unavailable',
])

const NON_RETRYABLE_ERROR_CODES = new Set([
  'invalid-input',
  'not-found',
  'account-not-usable',
  'device-busy',
  'risk-blocked',
  'circuit-open',
  'quota-exceeded',
  'needs-human-auth',
])

function computeStaggerMs(stagger, index, rng) {
  if (!stagger || index <= 0 || stagger.mode === 'none') return 0
  if (stagger.mode === 'fixed') {
    return Math.max(0, Number(stagger.fixedSeconds || 0) * 1000)
  }
  if (stagger.mode === 'random') {
    const sec = randomIntInclusive(Number(stagger.minSeconds || 0), Number(stagger.maxSeconds || 0), rng)
    return Math.max(0, sec * 1000)
  }
  return 0
}

function classifyFailureError(err, preflightResult = null) {
  if (!err && preflightResult && !preflightResult.ok) {
    const firstFail = preflightResult.checks.find((c) => !c.ok)
    const errCode =
      firstFail?.errorCode ||
      (firstFail?.code === 'needs-human-auth' ? AUTOMATION_ERROR_CODES.HUMAN_AUTH_REQUIRED : null)
    const isHumanAuth =
      firstFail?.code === 'needs-human-auth' ||
      errCode === AUTOMATION_ERROR_CODES.HUMAN_AUTH_REQUIRED ||
      errCode === AUTOMATION_ERROR_CODES.CAPTCHA_REQUIRED
    return {
      status: isHumanAuth ? 'needs_human_auth' : 'failed',
      code: firstFail?.code || 'invalid-input',
      errorCode: errCode || null,
      message: firstFail?.message || '前置检查失败',
      retryable: firstFail?.code === 'wda-unavailable' || firstFail?.code === 'device-offline',
    }
  }

  const code = err?.code || 'runtime-unavailable'
  const detailErrCode = err?.details?.errorCode || null
  if (detailErrCode === AUTOMATION_ERROR_CODES.CANCELLED) {
    return {
      status: 'cancelled',
      code: 'conflict',
      errorCode: AUTOMATION_ERROR_CODES.CANCELLED,
      message: err?.message || '自动化任务已取消',
      retryable: false,
    }
  }
  if (
    code === 'needs-human-auth' ||
    detailErrCode === AUTOMATION_ERROR_CODES.HUMAN_AUTH_REQUIRED ||
    detailErrCode === AUTOMATION_ERROR_CODES.CAPTCHA_REQUIRED
  ) {
    return {
      status: 'needs_human_auth',
      code: 'needs-human-auth',
      errorCode: detailErrCode || AUTOMATION_ERROR_CODES.HUMAN_AUTH_REQUIRED,
      message: err?.message || '检测到账号认证或安全验证拦截，等待人工处理',
      retryable: false,
    }
  }
  return {
    status: 'failed',
    code,
    errorCode: detailErrCode,
    message: err instanceof Error ? err.message : String(err || '任务执行失败'),
    retryable: RETRYABLE_ERROR_CODES.has(code) && !NON_RETRYABLE_ERROR_CODES.has(code),
  }
}

/**
 * Serial-per-device execution engine for local automation scripts.
 * Supports dryRun previews, idempotency deduplication, auto retries (0-3),
 * manual retry cap (max 5, code 48000), cancellation (20002), and human-auth halt (20115/20133).
 */
export function createRunExecutor({
  scriptRegistry,
  runLogStore,
  dictStore,
  accountsStore,
  devicesStore,
  deviceDriver,
  riskController,
  progressHub = null,
  logger,
  now = () => Date.now(),
  sleep = abortableSleep,
  rng = Math.random,
  onRunSettled = null,
} = {}) {
  function emitAutomationProgress(run, status, detail = '', percent = null) {
    if (!progressHub || !run?.id) return
    const normalized = status === 'succeeded'
      ? 'completed'
      : (status === 'cancelled' || status === 'needs_human_auth' || status === 'failed' ? status : 'running')
    progressHub.upsert?.({
      id: run.id,
      kind: 'automation',
      label: `${run.scriptId || 'automation'} (${String(run.id).slice(-6)})`,
      status: normalized,
      phase: status,
      percent: normalized === 'completed' ? 100 : percent,
      detail,
    })
  }
  if (!scriptRegistry || !runLogStore || !accountsStore || !devicesStore || !deviceDriver) {
    throw new SocialError(
      'invalid-input',
      'createRunExecutor requires scriptRegistry, runLogStore, accountsStore, devicesStore, and deviceDriver',
    )
  }

  let disposing = false
  const deviceQueues = new Map()
  const activeRuns = new Map()
  const retryLocks = new Map()
  const settleListeners = new Set()
  if (typeof onRunSettled === 'function') {
    settleListeners.add(onRunSettled)
  }

  function addSettleListener(fn) {
    if (typeof fn === 'function') settleListeners.add(fn)
    return () => settleListeners.delete(fn)
  }

  function enqueueOnDevice(deviceKey, fn) {
    const prev = deviceQueues.get(deviceKey) || Promise.resolve()
    const next = prev.then(fn, fn)
    const cleanTail = next.then(
      () => {
        if (deviceQueues.get(deviceKey) === cleanTail) {
          deviceQueues.delete(deviceKey)
        }
      },
      () => {
        if (deviceQueues.get(deviceKey) === cleanTail) {
          deviceQueues.delete(deviceKey)
        }
      },
    )
    deviceQueues.set(deviceKey, cleanTail)
    return next
  }

  async function resolveAccountTargets(accountIds, { failOnMissing = true } = {}) {
    const targets = []
    for (const accountId of accountIds) {
      let account = null
      let resolveError = null
      try {
        account = await accountsStore.getById(accountId)
      } catch (err) {
        if (failOnMissing) throw err
        resolveError = err instanceof Error ? err.message : String(err)
      }
      let device = null
      const deviceId = account?.deviceId || null
      if (account && deviceId) {
        try {
          device = await devicesStore.getById(deviceId)
        } catch (err) {
          if (failOnMissing) throw err
          resolveError = err instanceof Error ? err.message : String(err)
        }
      }
      targets.push({ accountId, account, deviceId, device, resolveError })
    }
    return targets
  }

  async function runDryPreview({
    script,
    params,
    targets,
    stagger,
    caller,
  }) {
    const preflightResults = []
    const queueConflicts = []

    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i]
      if (!target.account) {
        preflightResults.push({
          accountId: target.accountId,
          deviceId: null,
          ok: false,
          checks: [{ name: 'account', ok: false, code: 'not-found', message: target.resolveError || '账号不存在' }],
        })
        continue
      }
      const preflight = await script.preflight({
        account: target.account,
        device: target.device,
        deviceDriver,
        riskController,
        dictStore,
        params,
        caller,
        enforceAgentUsable: caller === 'agent',
      })
      preflightResults.push({
        accountId: target.accountId,
        deviceId: target.deviceId,
        ok: preflight.ok,
        checks: preflight.checks,
      })
      if (target.deviceId && deviceQueues.has(target.deviceId)) {
        queueConflicts.push({
          accountId: target.accountId,
          deviceId: target.deviceId,
          reason: '目标设备当前仍有排队或运行中的自动化任务，提交后将按设备串行排队',
        })
      }
    }

    const ready = preflightResults.every((item) => item.ok)
    return {
      dryRun: true,
      ready,
      scriptId: script.id,
      stagger: stagger || { mode: 'none', fixedSeconds: 0, minSeconds: 0, maxSeconds: 0 },
      preflightResults,
      queueConflicts,
    }
  }

  async function executeSingleTask({
    runId,
    task,
    target,
    script,
    params,
    caller,
    retryPolicy,
    staggerMs,
    runSignal,
  }) {
    const maxAutoRetries = Math.min(
      AUTOMATION_LIMITS.MAX_AUTO_RETRIES,
      Math.max(0, Number(retryPolicy?.maxAutoRetries ?? 0)),
    )
    const backoffMs = Math.max(0, Number(retryPolicy?.backoffMs ?? 5000))

    const writeLog = (level, stage, message, detail) =>
      runLogStore.appendTaskLog(runId, task.id, { level, stage, message, detail })

    if (staggerMs > 0) {
      await writeLog('info', 'stagger', `按错峰策略等待 ${Math.round(staggerMs / 1000)} 秒后执行`)
      try {
        await sleep(staggerMs, runSignal)
      } catch (err) {
        const classified = classifyFailureError(err)
        await runLogStore.updateTask(runId, task.id, {
          status: classified.status,
          errorCode: classified.errorCode,
          errorMessage: classified.message,
          finishedAt: new Date(now()).toISOString(),
        })
        await writeLog('warn', 'cancel', classified.message)
        return
      }
    }

    if (disposing || runSignal.aborted) {
      await runLogStore.updateTask(runId, task.id, {
        status: 'cancelled',
        errorCode: AUTOMATION_ERROR_CODES.CANCELLED,
        errorMessage: '自动化任务已取消',
        finishedAt: new Date(now()).toISOString(),
      })
      return
    }

    if (!target.account || target.resolveError) {
      const msg = target.resolveError || `账号或绑定设备解析失败：${target.accountId}`
      await runLogStore.updateTask(runId, task.id, {
        status: 'failed',
        errorCode: 'not-found',
        errorMessage: msg,
        finishedAt: new Date(now()).toISOString(),
      })
      await writeLog('error', 'resolve', msg)
      return
    }

    const startTs = new Date(now()).toISOString()
    await runLogStore.updateTask(runId, task.id, {
      status: 'running',
      startedAt: startTs,
    })
    emitAutomationProgress({ id: runId, scriptId: script.id }, 'running', task.accountId, null)

    let latestStats = task.stats
    let latestSteps = [...(task.stepsCompleted || [])]

    for (let attempt = 0; attempt <= maxAutoRetries; attempt += 1) {
      if (disposing || runSignal.aborted) {
        await runLogStore.updateTask(runId, task.id, {
          status: 'cancelled',
          errorCode: AUTOMATION_ERROR_CODES.CANCELLED,
          errorMessage: '自动化任务已取消',
          autoRetriesUsed: attempt,
          finishedAt: new Date(now()).toISOString(),
        })
        await writeLog('warn', 'cancel', '任务在启动前被取消')
        return
      }

      const preflight = await script.preflight({
        account: target.account,
        device: target.device,
        deviceDriver,
        riskController,
        dictStore,
        params,
        caller,
        enforceAgentUsable: caller === 'agent',
      })

      if (!preflight.ok) {
        const failure = classifyFailureError(null, preflight)
        if (failure.retryable && attempt < maxAutoRetries) {
          await writeLog('warn', 'preflight', `前置检查异常（将第 ${attempt + 1} 次自动重试）：${failure.message}`)
          try {
            await sleep(backoffMs * (attempt + 1), runSignal)
          } catch (sleepErr) {
            const cancelled = classifyFailureError(sleepErr)
            await runLogStore.updateTask(runId, task.id, {
              status: cancelled.status,
              errorCode: cancelled.errorCode,
              errorMessage: cancelled.message,
              autoRetriesUsed: attempt,
              finishedAt: new Date(now()).toISOString(),
            })
            return
          }
          continue
        }
        await runLogStore.updateTask(runId, task.id, {
          status: failure.status,
          errorCode: failure.errorCode || failure.code,
          errorMessage: failure.message,
          autoRetriesUsed: attempt,
          finishedAt: new Date(now()).toISOString(),
        })
        await writeLog('error', 'preflight', failure.message, { checks: preflight.checks })
        return
      }

      let leaseAcquired = false
      const deviceId = target.deviceId || preflight.deviceId
      const bufferedLogs = []
      try {
        deviceDriver.acquireLease({
          deviceId,
          accountId: target.account.id,
          purpose: 'automation',
          caller: 'automation',
        })
        leaseAcquired = true

        const result = await script.execute(
          {
            runId,
            taskId: task.id,
            account: target.account,
            device: target.device,
            deviceDriver,
            riskController,
            dictStore,
            params,
            sleep,
            rng,
            now,
            log(level, stage, message, detail) {
              bufferedLogs.push({
                ts: new Date(now()).toISOString(),
                level,
                stage,
                message,
                ...(detail !== undefined ? { detail } : {}),
              })
            },
          },
          runSignal,
        )

        if (result?.stats) latestStats = result.stats
        if (Array.isArray(result?.stepsCompleted)) latestSteps = result.stepsCompleted

        if (result?.status === 'needs_human_auth') {
          await runLogStore.updateTask(runId, task.id, (prev) => ({
            status: 'needs_human_auth',
            errorCode: result.errorCode || AUTOMATION_ERROR_CODES.HUMAN_AUTH_REQUIRED,
            errorMessage: result.errorMessage || '检测到人机验证，等待人工介入',
            stats: latestStats,
            stepsCompleted: latestSteps,
            autoRetriesUsed: attempt,
            finishedAt: new Date(now()).toISOString(),
            logs: [...(prev.logs || []), ...bufferedLogs],
          }))
          return
        }

        if (result?.status === 'cancelled') {
          await runLogStore.updateTask(runId, task.id, (prev) => ({
            status: 'cancelled',
            errorCode: result.errorCode || AUTOMATION_ERROR_CODES.CANCELLED,
            errorMessage: result.errorMessage || '自动化任务已取消',
            stats: latestStats,
            stepsCompleted: latestSteps,
            autoRetriesUsed: attempt,
            finishedAt: new Date(now()).toISOString(),
            logs: [...(prev.logs || []), ...bufferedLogs],
          }))
          return
        }

        await runLogStore.updateTask(runId, task.id, (prev) => ({
          status: 'succeeded',
          errorCode: null,
          errorMessage: null,
          stats: latestStats,
          stepsCompleted: latestSteps,
          autoRetriesUsed: attempt,
          finishedAt: new Date(now()).toISOString(),
          logs: [...(prev.logs || []), ...bufferedLogs],
        }))
        return
      } catch (err) {
        const failure = classifyFailureError(err)
        if (failure.status === 'cancelled') {
          await runLogStore.updateTask(runId, task.id, (prev) => ({
            ...prev,
            status: 'cancelled',
            errorCode: AUTOMATION_ERROR_CODES.CANCELLED,
            errorMessage: failure.message,
            stats: latestStats,
            stepsCompleted: latestSteps,
            autoRetriesUsed: attempt,
            finishedAt: new Date(now()).toISOString(),
            logs: [...(prev.logs || []), ...bufferedLogs],
          }))
          await writeLog('warn', 'cancel', failure.message)
          return
        }

        if (failure.status === 'needs_human_auth') {
          await runLogStore.updateTask(runId, task.id, (prev) => ({
            ...prev,
            status: 'needs_human_auth',
            errorCode: failure.errorCode,
            errorMessage: failure.message,
            stats: latestStats,
            stepsCompleted: latestSteps,
            autoRetriesUsed: attempt,
            finishedAt: new Date(now()).toISOString(),
            logs: [...(prev.logs || []), ...bufferedLogs],
          }))
          await writeLog('warn', 'guard', failure.message)
          return
        }

        if (failure.retryable && attempt < maxAutoRetries) {
          if (bufferedLogs.length > 0) {
            await runLogStore.updateTask(runId, task.id, (prev) => ({
              ...prev,
              logs: [...(prev.logs || []), ...bufferedLogs],
            }))
          }
          await writeLog('warn', 'retry', `执行遇到可恢复错误（第 ${attempt + 1} 次自动重试）：${failure.message}`)
          try {
            await sleep(backoffMs * (attempt + 1), runSignal)
          } catch (sleepErr) {
            const cancelled = classifyFailureError(sleepErr)
            await runLogStore.updateTask(runId, task.id, {
              status: cancelled.status,
              errorCode: cancelled.errorCode,
              errorMessage: cancelled.message,
              autoRetriesUsed: attempt,
              finishedAt: new Date(now()).toISOString(),
            })
            return
          }
          continue
        }

        await runLogStore.updateTask(runId, task.id, (prev) => ({
          ...prev,
          status: 'failed',
          errorCode: failure.errorCode || failure.code,
          errorMessage: failure.message,
          stats: latestStats,
          stepsCompleted: latestSteps,
          autoRetriesUsed: attempt,
          finishedAt: new Date(now()).toISOString(),
          logs: [...(prev.logs || []), ...bufferedLogs],
        }))
        await writeLog('error', 'execute', failure.message)
        return
      } finally {
        if (leaseAcquired) {
          try {
            deviceDriver.releaseLease({
              deviceId,
              accountId: target.account.id,
              caller: 'automation',
            })
          } catch (releaseErr) {
            logger?.warn?.('omnimux-social: release automation lease warning', {
              runId,
              taskId: task.id,
              deviceId,
              error: releaseErr instanceof Error ? releaseErr.message : String(releaseErr),
            })
          }
        }
      }
    }
  }

  /**
   * Submit a batch automation run (or inspect a non-mutating dryRun preview).
   */
  async function enqueueBatch(request = {}) {
    if (disposing && !request.dryRun) {
      throw new SocialError('runtime-unavailable', '自动化执行器正在关闭，停止接收新任务')
    }

    const script = scriptRegistry.get(request.scriptId)
    const validatedParams = script.validateParams(request.params ?? {})
    const accountIds = normalizeUniqueIdList(request.accountIds, 'accountIds', {
      required: true,
      maxItems: AUTOMATION_LIMITS.MAX_ACCOUNT_BATCH,
    })
    const caller = request.caller || 'automation'
    const trigger = request.trigger || 'manual'
    const dryRun = Boolean(request.dryRun)

    const idempotencyKey =
      !dryRun && typeof request.idempotencyKey === 'string' && request.idempotencyKey.trim()
        ? request.idempotencyKey.trim()
        : null

    if (idempotencyKey) {
      const existing = await runLogStore.findByIdempotencyKey(idempotencyKey)
      if (existing) {
        return {
          deduplicated: true,
          run: existing,
          completion: activeRuns.get(existing.id)?.promise || Promise.resolve(existing),
        }
      }
    }

    const targets = await resolveAccountTargets(accountIds, { failOnMissing: trigger !== 'schedule' })

    if (dryRun) {
      return runDryPreview({
        script,
        params: validatedParams,
        targets,
        stagger: request.stagger,
        caller,
      })
    }

    const taskSeeds = targets.map((t) => ({
      accountId: t.accountId,
      deviceId: t.deviceId,
      status: 'queued',
      manualRetryCount: Number(request.manualRetryCount ?? 0),
    }))

    const { deduplicated, run } = await runLogStore.createRun({
      planId: request.planId ?? null,
      scriptId: script.id,
      trigger,
      idempotencyKey,
      dryRun: false,
      manualRetryCount: Number(request.manualRetryCount ?? 0),
      parentRunId: request.parentRunId ?? null,
      params: validatedParams,
      stagger: request.stagger,
      retryPolicy: request.retryPolicy,
      tasks: taskSeeds,
    })

    if (deduplicated) {
      return {
        deduplicated: true,
        run,
        completion: activeRuns.get(run.id)?.promise || Promise.resolve(run),
      }
    }

    const abortController = new AbortController()
    const targetByAccount = new Map(targets.map((t) => [t.accountId, t]))
    emitAutomationProgress(run, 'queued', `${run.tasks.length} target(s)`, 0)

    const runPromise = (async () => {
      try {
        const taskPromises = run.tasks.map((task, idx) => {
          const target = targetByAccount.get(task.accountId)
          const deviceKey = target?.deviceId || `unbound:${task.accountId}`
          const staggerMs = computeStaggerMs(request.stagger, idx, rng)
          return enqueueOnDevice(deviceKey, () =>
            executeSingleTask({
              runId: run.id,
              task,
              target,
              script,
              params: validatedParams,
              caller,
              retryPolicy: request.retryPolicy,
              staggerMs,
              runSignal: abortController.signal,
            }),
          )
        })

        await Promise.allSettled(taskPromises)
        const finalRun = await runLogStore.updateRun(run.id, (cur) => ({
          finishedAt: cur.finishedAt || new Date(now()).toISOString(),
        }))
        emitAutomationProgress(finalRun, finalRun.status, `${finalRun.tasks?.length || 0} target(s)`)

        if (!disposing) {
          for (const listener of settleListeners) {
            try {
              await listener(finalRun)
            } catch (err) {
              logger?.warn?.('omnimux-social: automation onRunSettled listener warning', {
                runId: finalRun.id,
                error: err instanceof Error ? err.message : String(err),
              })
            }
          }
        }
        return finalRun
      } finally {
        activeRuns.delete(run.id)
      }
    })()

    activeRuns.set(run.id, { abortController, promise: runPromise })

    if (request.waitForCompletion) {
      const completed = await runPromise
      return { deduplicated: false, run: completed, completion: Promise.resolve(completed) }
    }

    return {
      deduplicated: false,
      run,
      completion: runPromise,
    }
  }

  /**
   * Cancel an active or queued automation run (marks unfinished tasks with 20002).
   */
  async function cancelRun(runId) {
    const run = await runLogStore.getRunById(runId)
    if (['succeeded', 'failed', 'cancelled'].includes(run.status)) {
      return { cancelled: false, reason: 'already_terminal', run }
    }

    const active = activeRuns.get(run.id)
    if (active) {
      active.abortController.abort()
      await active.promise.catch((err) => {
        logger?.warn?.('omnimux-social: automation cancel await warning', {
          runId: run.id,
          error: err instanceof Error ? err.message : String(err),
        })
      })
      const latest = await runLogStore.getRunById(run.id)
      return { cancelled: true, run: latest }
    }

    const ts = new Date(now()).toISOString()
    const updated = await runLogStore.updateRun(run.id, (cur) => ({
      tasks: cur.tasks.map((t) =>
        ['queued', 'running', 'needs_human_auth'].includes(t.status)
          ? {
              ...t,
              status: 'cancelled',
              errorCode: AUTOMATION_ERROR_CODES.CANCELLED,
              errorMessage: '自动化任务已人工取消',
              finishedAt: t.finishedAt || ts,
              updatedAt: ts,
            }
          : t,
      ),
      finishedAt: ts,
    }))
    emitAutomationProgress(updated, 'cancelled', 'Cancelled')
    return { cancelled: true, run: updated }
  }

  /**
   * Manually retry failed/cancelled tasks of an existing run (hard cap: 5 retries -> 48000).
   */
  async function retryRun(runId, { caller = 'automation', waitForCompletion = false } = {}) {
    const previousLock = retryLocks.get(runId) || Promise.resolve()
    let releaseLock
    const currentLock = new Promise((resolve) => {
      releaseLock = resolve
    })
    const lockChain = previousLock.then(() => currentLock, () => currentLock)
    retryLocks.set(runId, lockChain)

    await previousLock.catch(() => {})
    try {
      const prev = await runLogStore.getRunById(runId)
      if (['queued', 'running'].includes(prev.status)) {
        throw new SocialError('conflict', '运行中的任务不可直接重跑，请先等待完成或取消')
      }

      const currentRetryCount = Math.max(
        Number(prev.manualRetryCount || 0),
        Number(prev.manualRetriesTriggered || 0),
      )
      if (currentRetryCount >= AUTOMATION_LIMITS.MAX_MANUAL_RETRIES) {
        throw new SocialError(
          'quota-exceeded',
          `人工重跑次数已达上限（最多 ${AUTOMATION_LIMITS.MAX_MANUAL_RETRIES} 次）`,
          {
            errorCode: AUTOMATION_ERROR_CODES.RETRY_LIMIT_EXCEEDED,
            maxManualRetries: AUTOMATION_LIMITS.MAX_MANUAL_RETRIES,
            currentRetryCount,
            runId: prev.id,
          },
        )
      }

      const retryAccountIds = prev.tasks
        .filter((t) => t.status !== 'succeeded')
        .map((t) => t.accountId)
      if (retryAccountIds.length === 0) {
        throw new SocialError('conflict', '该次运行全部子任务均已成功，无需重跑')
      }

      const retryParams = prev.params || {}
      const retryStagger = prev.stagger || { mode: 'none', fixedSeconds: 0, minSeconds: 0, maxSeconds: 0 }
      const retryPolicy = prev.retryPolicy || { maxAutoRetries: 0, backoffMs: 5000 }

      const nextManualRetryCount = currentRetryCount + 1
      await runLogStore.updateRun(prev.id, {
        manualRetriesTriggered: nextManualRetryCount,
      })

      try {
        return await enqueueBatch({
          planId: prev.planId,
          scriptId: prev.scriptId,
          accountIds: retryAccountIds,
          params: retryParams,
          stagger: retryStagger,
          retryPolicy,
          trigger: 'retry',
          caller,
          manualRetryCount: nextManualRetryCount,
          parentRunId: prev.id,
          waitForCompletion,
        })
      } catch (err) {
        await runLogStore.updateRun(prev.id, {
          manualRetriesTriggered: prev.manualRetriesTriggered ?? currentRetryCount,
        }).catch((rollbackErr) => {
          logger?.warn?.('omnimux-social: rollback manualRetriesTriggered warning', {
            runId: prev.id,
            error: rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr),
          })
        })
        throw err
      }
    } finally {
      releaseLock()
      if (retryLocks.get(runId) === lockChain) {
        retryLocks.delete(runId)
      }
    }
  }

  /**
   * Resume a paused needs_human_auth run after the user finishes captcha/login verification.
   */
  async function resumeHumanAuth(runId, opts = {}) {
    const run = await runLogStore.getRunById(runId)
    if (run.status !== 'needs_human_auth') {
      throw new SocialError('conflict', `仅处于 needs_human_auth 状态的任务可恢复执行，当前为 ${run.status}`)
    }
    return retryRun(runId, opts)
  }

  /**
   * Abort active runs and wait briefly for clean lease release during plugin unload.
   */
  async function dispose({ waitMs = 2000 } = {}) {
    disposing = true
    const entries = [...activeRuns.values()]
    for (const entry of entries) {
      entry.abortController.abort()
    }
    if (entries.length === 0) {
      return { ok: true, waited: 0 }
    }
    let timer = null
    try {
      await Promise.race([
        Promise.allSettled(entries.map((e) => e.promise)),
        new Promise((resolve) => {
          timer = setTimeout(resolve, waitMs)
          timer.unref?.()
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
    return { ok: true, waited: entries.length }
  }

  function getActiveRunIds() {
    return [...activeRuns.keys()]
  }

  return {
    enqueueBatch,
    cancelRun,
    retryRun,
    resumeHumanAuth,
    addSettleListener,
    dispose,
    getActiveRunIds,
  }
}
