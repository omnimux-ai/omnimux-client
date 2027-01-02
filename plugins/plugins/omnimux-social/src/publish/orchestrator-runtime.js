import { SocialError } from '../errors.js'
import { isOfficialAccountId } from '../official/service.js'
import { resolveExitKey } from '../risk/controller.js'

export const ACTIVE_PUBLISH_STATUSES = new Set(['queued', 'inject', 'submitting'])

/**
 * Guard against blind duplicate retries.
 * Strictly returns `false` for `uncertain` tasks (or any task whose submit click was already dispatched).
 * @param {object | null | undefined} task
 * @returns {boolean}
 */
export function isRetryableTask(task) {
  if (!task || typeof task !== 'object') return false
  if (task.status === 'uncertain' || task.ambiguousAfterSubmit === true) return false
  if (task.status === 'published' || task.status === 'saved_to_platform_draft' || task.status === 'cancelled') return false
  if (task.status === 'awaiting_confirm' || task.status === 'submitting' || task.status === 'queued' || task.status === 'inject') return false
  if (task.status === 'scheduled' || task.status === 'paused_schedule') return false
  return task.status === 'failed' || task.status === 'needs_human_auth' || task.status === 'draft' || task.status === 'missed'
}

export function isAccountLoginConfirmedInvalid(account) {
  if (!account) return false
  if (account.loginState === 'expired' || account.loginState === 'suspended') return true
  if (account.loginState === 'needs_login' && Boolean(account.lastProbedAt)) return true
  return false
}

export function buildTaskLabel(record, task) {
  const platform = record?.platform || task?.platform || ''
  const handle = task?.handle || task?.accountId || ''
  if (record?.title) {
    return `${handle ? `${handle} - ` : ''}${record.title}`
  }
  return `${platform} ${handle}`.trim() || String(task?.id || 'publish')
}

export function selectTargetTasks(record, taskId) {
  if (taskId) {
    const found = record.tasks.find((t) => t.id === taskId)
    if (!found) throw new SocialError('not-found', `Publish task "${taskId}" not found`)
    return [found]
  }
  return record.tasks
}

export function resolvePublishQueueKey(account, task) {
  const isDevice = account?.runtimeKind === 'device' || task?.runtimeKind === 'device'
  const deviceId = account?.deviceId || task?.deviceId || null
  if (isDevice && deviceId) {
    return `device:${deviceId}`
  }
  return String(task?.accountId || account?.id || '__default__')
}

export function buildActiveFarmMap(farms) {
  const activeFarmByProfileId = new Map()
  for (const farm of Array.isArray(farms) ? farms : []) {
    if (!farm || farm.paused === true || farm.status === 'paused' || farm.status === 'completed' || farm.done === true) continue
    const targets = Array.isArray(farm.targets)
      ? farm.targets
      : Array.isArray(farm.profiles)
        ? farm.profiles
        : []
    for (const t of targets) {
      const pid = typeof t?.id === 'string' ? t.id : (typeof t?.profile_id === 'string' ? t.profile_id : '')
      if (pid && !activeFarmByProfileId.has(pid)) {
        activeFarmByProfileId.set(pid, {
          farmId: farm.id || null,
          name: farm.name || farm.spec?.name || farm.id || 'warmup',
        })
      }
    }
  }
  return activeFarmByProfileId
}

export function resolveProxyForAccount(account, ctxData) {
  const device = account?.deviceId ? ctxData.devicesById?.get(account.deviceId) || null : null
  const profile = account?.profileId ? ctxData.profilesById.get(account.profileId) || null : null
  const effectiveProxyId = account?.proxyId || profile?.proxy_id || profile?.proxy?.id || null
  const proxy = effectiveProxyId ? ctxData.proxiesById.get(effectiveProxyId) || profile?.proxy || null : profile?.proxy || null
  return { profile, proxy, device, exitKey: resolveExitKey({ account, proxy, profile, device }) }
}

/**
 * Classify an unexpected adapter submission failure into either an uncertain post-submit
 * outcome or a non-clicked failure outcome.
 */
export function classifySubmitError(
  err,
  adapter,
  { uncertainMessagePrefix = 'Publish state became uncertain after click', preserveSocialErrorCode = false } = {},
) {
  const clicked = Boolean(
    err && typeof err === 'object' && ('clickDispatched' in err ? err.clickDispatched : 'ambiguousAfterSubmit' in err ? err.ambiguousAfterSubmit : false),
  )
  const msg = err instanceof Error ? err.message : String(err)
  return clicked
    ? {
        ok: false,
        status: 'uncertain',
        reasonCode: 'post_submit_error',
        studioUrl: adapter.studioUrl,
        ambiguousAfterSubmit: true,
        message: `${uncertainMessagePrefix}: ${msg}`,
      }
    : {
        ok: false,
        status: 'failed',
        reasonCode: preserveSocialErrorCode && err instanceof SocialError ? err.code : 'submit-failed',
        studioUrl: adapter.studioUrl,
        ambiguousAfterSubmit: false,
        message: msg,
      }
}

export function getSummaryFromRecords(records = []) {
  let awaitingConfirm = 0
  let uncertain = 0
  let needsHumanAuth = 0
  let published = 0
  let savedToPlatformDraft = 0
  let scheduled = 0
  let pausedSchedule = 0
  let missed = 0
  for (const r of records) {
    for (const t of r.tasks || []) {
      if (t.status === 'awaiting_confirm') awaitingConfirm += 1
      else if (t.status === 'uncertain') uncertain += 1
      else if (t.status === 'needs_human_auth') needsHumanAuth += 1
      else if (t.status === 'published') published += 1
      else if (t.status === 'saved_to_platform_draft') savedToPlatformDraft += 1
      else if (t.status === 'scheduled') scheduled += 1
      else if (t.status === 'paused_schedule') pausedSchedule += 1
      else if (t.status === 'missed') missed += 1
    }
  }
  return {
    recordsTotal: records.length,
    awaitingConfirm,
    uncertain,
    needsHumanAuth,
    published,
    savedToPlatformDraft,
    scheduled,
    pausedSchedule,
    missed,
  }
}

/**
 * Single owner of mutable publish orchestrator runtime state (queues, abort controllers,
 * cancellation markers, external window tracking) and shared coordination helpers.
 */
export function createPublishRuntime({
  accountsStore,
  officialService = null,
  driver,
  devicesStore = null,
  deviceDriver = null,
  recordsStore,
  riskController,
  sessionPool = null,
  configStore = null,
  progressHub = null,
  onPublishedAccount,
  logger,
}) {
  const accountJobTails = new Map()
  const activeJobs = new Set()
  const activeTaskControllers = new Map()
  const cancelledTaskIds = new Set()
  const cancelledDuringSubmitTaskIds = new Set()
  const externalWindowTaskIds = new Set()
  let disposed = false

  function registerTaskController(taskId, controller) {
    activeTaskControllers.set(taskId, controller)
  }

  function unregisterTaskController(taskId) {
    activeTaskControllers.delete(taskId)
  }

  function abortActiveTask(taskId) {
    const controller = activeTaskControllers.get(taskId)
    if (controller && !controller.signal.aborted) {
      controller.abort()
      return true
    }
    return false
  }

  function isTaskCancelled(taskId) {
    return cancelledTaskIds.has(taskId)
  }

  function markTaskCancelled(taskId, { duringSubmit = false } = {}) {
    cancelledTaskIds.add(taskId)
    if (duringSubmit) {
      cancelledDuringSubmitTaskIds.add(taskId)
    }
  }

  function wasCancelledDuringSubmit(taskId) {
    return cancelledDuringSubmitTaskIds.has(taskId)
  }

  function clearTaskCancellation(taskId) {
    cancelledTaskIds.delete(taskId)
    cancelledDuringSubmitTaskIds.delete(taskId)
  }

  function markExternalWindow(taskId) {
    externalWindowTaskIds.add(taskId)
  }

  function consumeExternalWindow(taskId) {
    return externalWindowTaskIds.delete(taskId)
  }

  async function resolveUploadTimeoutMs() {
    if (typeof configStore?.load !== 'function') return 600_000
    try {
      const cfg = await configStore.load()
      const sec = Number(cfg?.publishUploadTimeoutSeconds)
      return Number.isFinite(sec) ? Math.max(120, Math.min(1800, Math.round(sec))) * 1000 : 600_000
    } catch (err) {
      logger?.warn?.('omnimux-social: load upload timeout warning', { error: err?.message })
      return 600_000
    }
  }

  function withOptionalProfileLock(profileId, fn) {
    if (profileId && typeof sessionPool?.withProfileLock === 'function') {
      return sessionPool.withProfileLock(profileId, fn)
    }
    return fn()
  }

  async function probeExternalWindowReuse({ taskId, profile, headless }) {
    if (!profile?.id) return false
    if (profile.running === true || profile.status === 'running') {
      markExternalWindow(taskId)
      return true
    }
    if (typeof driver?.launchProfile === 'function') {
      try {
        const launchRes = await driver.launchProfile({
          id: profile.id,
          cdp: true,
          background: headless !== false,
          reuseIfRunning: true,
        })
        if (launchRes?.reused === true) {
          markExternalWindow(taskId)
          return true
        }
      } catch (err) {
        logger?.warn?.('omnimux-social: launchProfile reuse probe warning', {
          profileId: profile.id,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    return false
  }

  function emitProgress({ record, task, status, phase = '', percent = null, detail = '' }) {
    if (!progressHub || !task?.id) return
    const recId = record?.id || task.recordId || ''
    const id = recId ? `publish:${recId}:${task.id}` : `publish:${task.id}`
    progressHub.upsert({
      id,
      kind: 'publish',
      label: buildTaskLabel(record, task),
      status,
      phase,
      percent,
      detail,
      platform: record?.platform || task.platform || null,
      accountId: task.accountId || null,
      recordId: recId || null,
      taskId: task.id,
    })
  }

  function createTaskProgressReporter(recordId, taskId, meta = {}) {
    let lastWriteAt = 0
    let lastPhase = ''
    let pending = Promise.resolve()
    return (progress = {}) => {
      const nowMs = Date.now()
      const phase = String(progress.phase || '')
      if (phase === lastPhase && nowMs - lastWriteAt < 400 && progress.percent !== 100) return
      lastPhase = phase
      lastWriteAt = nowMs
      const payload = {
        phase: phase || 'uploading',
        percent: typeof progress.percent === 'number' ? Math.max(0, Math.min(100, Math.round(progress.percent))) : null,
        detail: typeof progress.detail === 'string' ? progress.detail : '',
        updatedAt: new Date(nowMs).toISOString(),
      }
      if (progressHub) {
        progressHub.upsert({
          id: `publish:${recordId}:${taskId}`,
          kind: 'publish',
          label: meta.label || taskId,
          status: 'running',
          phase: payload.phase,
          percent: payload.percent,
          detail: payload.detail,
          platform: meta.platform || null,
          accountId: meta.accountId || null,
          recordId,
          taskId,
        })
      }
      pending = pending
        .then(() =>
          recordsStore.updateTask(recordId, taskId, (prev) => (
            ACTIVE_PUBLISH_STATUSES.has(prev.status) || prev.status === 'inject'
              ? { progress: payload }
              : {}
          )),
        )
        .catch((err) => {
          logger?.warn?.('omnimux-social: task progress persist warning', { taskId, error: err?.message })
        })
    }
  }

  function enqueueAccountJob(accountId, runner) {
    const key = String(accountId || '__default__')
    const prev = accountJobTails.get(key) || Promise.resolve()
    const jobPromise = prev
      .catch(() => {})
      .then(async () => {
        if (disposed) return null
        return runner()
      })
    const tracked = jobPromise.finally(() => {
      activeJobs.delete(tracked)
      if (accountJobTails.get(key) === tracked) {
        accountJobTails.delete(key)
      }
    })
    activeJobs.add(tracked)
    accountJobTails.set(key, tracked)
    tracked.catch((err) => {
      logger?.warn?.('omnimux-social: background publish job failed', {
        accountId: key,
        error: err instanceof Error ? err.message : String(err),
      })
    })
    return tracked
  }

  async function surfaceBrowserForHumanAuth(profile, cdpSession = null) {
    if (profile?.id && typeof sessionPool?.detachUserInteractive === 'function') {
      await sessionPool.detachUserInteractive(profile.id).catch((err) => {
        logger?.warn?.('omnimux-social: detachUserInteractive warning', { profileId: profile.id, error: err?.message })
      })
    }
    if (cdpSession && typeof cdpSession.bringToFront === 'function') {
      const brought = await cdpSession.bringToFront().catch(() => false)
      if (brought !== false) return
    }
    if (profile?.id && typeof driver?.focusProfile === 'function') {
      await driver.focusProfile({ id: profile.id }).catch((err) => {
        logger?.warn?.('omnimux-social: focusProfile recovery warning', {
          profileId: profile.id,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }
  }

  function notifyPublishedAccount({ status, account, recordId, taskId }) {
    if (status !== 'published' || typeof onPublishedAccount !== 'function' || !account?.id) return
    Promise.resolve()
      .then(() => onPublishedAccount({ accountId: account.id, platform: account.platform, recordId, taskId }))
      .catch((err) => {
        logger?.warn?.('omnimux-social: post-publish analytics callback warning', {
          accountId: account.id,
          error: err instanceof Error ? err.message : String(err),
        })
      })
  }

  async function loadRuntimeContext({ platform = null, accountIds = null, includeOfficial = true } = {}) {
    const localAccounts = await accountsStore.list()
    const hasOfficialService = Boolean(officialService && typeof officialService.listAccounts === 'function')
    const platformAllowsOfficial = !platform || platform === 'tiktok'
    const targetsIncludeOfficial = !Array.isArray(accountIds)
      || accountIds.length === 0
      || accountIds.some((id) => isOfficialAccountId(id) || Boolean(officialService?.isOfficialAccountId?.(id)))
    let officialAccounts = []
    let officialStatus = { available: false, signedIn: false, error: null }
    if (hasOfficialService && includeOfficial !== false && platformAllowsOfficial && targetsIncludeOfficial) {
      try {
        const officialRes = await officialService.listAccounts()
        officialAccounts = Array.isArray(officialRes?.accounts) ? officialRes.accounts : []
        officialStatus = {
          available: officialRes?.available !== false,
          signedIn: officialRes?.signedIn !== false,
          error: officialRes?.error || null,
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        logger?.warn?.('omnimux-social: official accounts unavailable during publish context', { error: message })
        officialStatus = { available: true, signedIn: true, error: message }
      }
    }
    const accounts = [...localAccounts, ...officialAccounts]
    let profiles = []
    let proxies = []
    let devices = []
    try {
      const profRes = await driver.listProfiles({})
      profiles = Array.isArray(profRes?.profiles) ? profRes.profiles : []
    } catch (err) {
      logger?.warn?.('omnimux-social: listProfiles unavailable during publish context', { error: err?.message })
    }
    try {
      const proxyRes = await driver.listProxies()
      proxies = Array.isArray(proxyRes?.proxies) ? proxyRes.proxies : []
    } catch (err) {
      logger?.warn?.('omnimux-social: listProxies unavailable during publish context', { error: err?.message })
    }
    if (devicesStore && typeof devicesStore.list === 'function') {
      try {
        const devRes = await devicesStore.list()
        devices = Array.isArray(devRes) ? devRes : []
      } catch (err) {
        logger?.warn?.('omnimux-social: devicesStore unavailable during publish context', { error: err?.message })
      }
    }
    let activeFarmByProfileId = new Map()
    let farmsLoadError = null
    if (typeof driver?.listFarms === 'function') {
      try {
        const farmRes = await driver.listFarms()
        activeFarmByProfileId = buildActiveFarmMap(farmRes?.farms)
      } catch (err) {
        farmsLoadError = err instanceof Error ? err.message : String(err)
        logger?.warn?.('omnimux-social: listFarms unavailable during publish context (fail-closed for browser preflight/inject)', { error: farmsLoadError })
      }
    }
    return {
      accounts,
      accountsById: new Map(accounts.map((a) => [a.id, a])),
      officialStatus,
      profilesById: new Map(profiles.map((p) => [p.id, p])),
      proxiesById: new Map(proxies.map((p) => [p.id, p])),
      devicesById: new Map(devices.map((d) => [d.id, d])),
      profiles,
      proxies,
      devices,
      activeFarmByProfileId,
      farmsLoadError,
    }
  }

  async function finalizeTaskSubmitOutcome({ recordId, task, account, exitKey, adapter, outcome }) {
    if (outcome.status === 'published') {
      await riskController.recordWriteSuccess({ accountId: account.id, exitKey, detail: `published:${recordId}` })
    } else if (
      outcome.status === 'failed' &&
      outcome.reasonCode !== 'platform_draft_unsupported' &&
      outcome.reasonCode !== 'cancelled' &&
      outcome.reasonCode !== 'cancelled_by_user'
    ) {
      await riskController.recordWriteFailure({
        accountId: account.id,
        exitKey,
        reason: outcome.reasonCode || outcome.message || 'submit_failed',
        severe: outcome.severe === true,
      })
    }

    const ambiguous = Boolean(outcome.ambiguousAfterSubmit || outcome.status === 'uncertain')
    const nextStatus = ambiguous ? 'uncertain' : (outcome.status || 'uncertain')
    const updated = await recordsStore.updateTask(recordId, task.id, {
      status: nextStatus,
      ambiguousAfterSubmit: ambiguous,
      reasonCode: outcome.reasonCode || null,
      publishedUrl: outcome.publishedUrl || null,
      studioUrl: outcome.studioUrl || task.studioUrl || adapter.studioUrl,
      progress: null,
      message: outcome.message || null,
    })
    emitProgress({
      record: updated.record,
      task,
      status: nextStatus,
      phase: nextStatus,
      percent: nextStatus === 'published' || nextStatus === 'saved_to_platform_draft' ? 100 : null,
      detail: outcome.message || '',
    })
    return { record: updated.record, nextStatus }
  }

  async function resolveCancelledSubmitOutcome({ recordId, taskId, outcome, adapter }) {
    if (wasCancelledDuringSubmit(taskId)) {
      return {
        ok: false,
        status: 'uncertain',
        reasonCode: 'cancelled_during_submit',
        studioUrl: outcome?.studioUrl || adapter.studioUrl,
        ambiguousAfterSubmit: true,
        message: 'Publish task cancelled during submit; inspect Creator Studio before retrying.',
      }
    }
    const persisted = await recordsStore.getById(recordId).catch(() => null)
    const persistedTask = persisted?.tasks?.find((t) => t.id === taskId)
    if (persistedTask?.status === 'uncertain' || persistedTask?.ambiguousAfterSubmit) {
      return {
        ok: false,
        status: 'uncertain',
        reasonCode: persistedTask.reasonCode || 'cancelled_during_submit',
        studioUrl: outcome?.studioUrl || adapter.studioUrl,
        ambiguousAfterSubmit: true,
        message: persistedTask.message || 'Publish task cancelled during submit; inspect Creator Studio before retrying.',
      }
    }
    return {
      ok: false,
      status: 'cancelled',
      reasonCode: 'cancelled_by_user',
      studioUrl: outcome?.studioUrl || adapter.studioUrl,
      ambiguousAfterSubmit: false,
      message: 'Publish task cancelled by user.',
    }
  }

  async function rollbackUnfinishedClaims(recordId, claimed, historyDetail) {
    for (const entry of claimed) {
      if (entry.done) continue
      const tId = entry.taskId || entry.task?.id || entry.item?.task?.id
      if (!tId) continue
      const rolled = await recordsStore.updateTask(recordId, tId, (prev) => (
        prev.status === 'queued' || prev.status === 'submitting'
          ? { status: entry.prevStatus, historyDetail }
          : {}
      )).catch(() => null)
      if (progressHub) {
        emitProgress({
          record: rolled?.record || { id: recordId },
          task: entry.item?.task || entry.task || { id: tId },
          status: 'cancelled',
          phase: historyDetail || 'rollback',
          detail: 'Queued claim reverted before dispatch.',
        })
      }
    }
  }

  function runQueuedTaskWithFailureGuard({ recordId, taskId, studioUrl, fallbackCode, runner }) {
    return runner().catch(async (err) => {
      const msg = err instanceof Error ? err.message : String(err)
      const code = err instanceof SocialError ? err.code : fallbackCode
      const failedRes = await recordsStore.updateTask(recordId, taskId, {
        status: 'failed',
        reasonCode: code,
        studioUrl,
        progress: null,
        message: msg,
      }).catch((persistErr) => {
        logger?.warn?.('omnimux-social: failed to persist queued task error', {
          recordId,
          taskId,
          error: persistErr instanceof Error ? persistErr.message : String(persistErr),
        })
        return null
      })
      if (progressHub) {
        emitProgress({
          record: failedRes?.record || { id: recordId },
          task: failedRes?.task || { id: taskId },
          status: 'failed',
          phase: 'failed',
          detail: msg,
        })
      }
      return null
    })
  }

  async function dispose({ waitMs = 0 } = {}) {
    disposed = true
    for (const controller of activeTaskControllers.values()) {
      if (!controller.signal.aborted) {
        controller.abort()
      }
    }
    const pending = Promise.allSettled([...activeJobs])
    if (waitMs > 0 && activeJobs.size > 0) {
      await Promise.race([pending, new Promise((resolve) => setTimeout(resolve, waitMs))])
      return
    }
    await pending
  }

  return {
    registerTaskController,
    unregisterTaskController,
    abortActiveTask,
    isTaskCancelled,
    markTaskCancelled,
    wasCancelledDuringSubmit,
    clearTaskCancellation,
    markExternalWindow,
    consumeExternalWindow,
    resolveUploadTimeoutMs,
    withOptionalProfileLock,
    probeExternalWindowReuse,
    emitProgress,
    createTaskProgressReporter,
    enqueueAccountJob,
    surfaceBrowserForHumanAuth,
    notifyPublishedAccount,
    loadRuntimeContext,
    finalizeTaskSubmitOutcome,
    resolveCancelledSubmitOutcome,
    rollbackUnfinishedClaims,
    runQueuedTaskWithFailureGuard,
    dispose,
  }
}
