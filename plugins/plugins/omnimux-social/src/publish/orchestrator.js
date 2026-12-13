import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { assertAccountAgentUsable } from '../accounts/permission.js'
import { SocialError } from '../errors.js'
import { evaluateAccountConsistency } from '../engine/consistency.js'
import { resolveExitKey } from '../risk/controller.js'
import { createAdapterRegistry } from './adapters/registry.js'
import { confirmDevicePublish, preflightDeviceTask, prepareDevicePublish } from './device-runner.js'

/**
 * Guard against blind duplicate retries.
 * Strictly returns `false` for `uncertain` tasks (or any task whose submit click was already dispatched).
 * @param {object | null | undefined} task
 * @returns {boolean}
 */
export function isRetryableTask(task) {
  if (!task || typeof task !== 'object') return false
  if (task.status === 'uncertain' || task.ambiguousAfterSubmit === true) return false
  if (task.status === 'published' || task.status === 'cancelled') return false
  if (task.status === 'awaiting_confirm' || task.status === 'submitting' || task.status === 'queued' || task.status === 'inject') return false
  return task.status === 'failed' || task.status === 'needs_human_auth' || task.status === 'draft'
}

const ACTIVE_PUBLISH_STATUSES = new Set(['queued', 'inject', 'submitting'])

/**
 * 4-Stage browser-safe publish orchestrator (`draft -> preflight -> inject -> awaiting_confirm -> submitting -> published|needs_human_auth|failed|uncertain`).
 *
 * @param {{
 *   accountsStore: object,
 *   driver: object,
 *   mediaStore: object,
 *   recordsStore: object,
 *   riskController: object,
 *   adapters?: ReturnType<typeof createAdapterRegistry>,
 *   onPublishedAccount?: (info: { accountId: string, platform: string, recordId: string, taskId: string }) => unknown,
 *   logger?: object,
 * }} deps
 */
export function createPublishOrchestrator(deps) {
  const { accountsStore, devicesStore = null, driver, deviceDriver = null, mediaStore, recordsStore, riskController, onPublishedAccount, logger } = deps
  const adapters = deps.adapters || createAdapterRegistry()
  const accountJobTails = new Map()
  const activeJobs = new Set()
  let disposed = false

  function enqueueExecutionJob(queueKey, runner) {
    const key = String(queueKey || '__default__')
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

  async function loadRuntimeContext() {
    const accounts = await accountsStore.list()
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
    if (devicesStore) {
      try {
        devices = await devicesStore.list()
      } catch (err) {
        logger?.warn?.('omnimux-social: devices list unavailable during publish context', { error: err?.message })
      }
    }
    return {
      accounts,
      accountsById: new Map(accounts.map((a) => [a.id, a])),
      profilesById: new Map(profiles.map((p) => [p.id, p])),
      proxiesById: new Map(proxies.map((p) => [p.id, p])),
      devicesById: new Map(devices.map((d) => [d.id, d])),
      profiles,
      proxies,
      devices,
    }
  }

  function selectTargetTasks(record, taskId) {
    if (taskId) {
      const found = record.tasks.find((t) => t.id === taskId)
      if (!found) throw new SocialError('not-found', `Publish task "${taskId}" not found`)
      return [found]
    }
    return record.tasks
  }

  function resolveProxyForAccount(account, ctxData) {
    const device = account?.runtimeKind === 'device' && account?.deviceId
      ? ctxData.devicesById?.get(account.deviceId) || null
      : null
    const profile = account?.runtimeKind !== 'device' && account?.profileId
      ? ctxData.profilesById.get(account.profileId) || null
      : null
    const effectiveProxyId = account?.proxyId || profile?.proxy_id || profile?.proxy?.id || null
    const proxy = effectiveProxyId ? ctxData.proxiesById.get(effectiveProxyId) || profile?.proxy || null : profile?.proxy || null
    return { profile, proxy, device, exitKey: resolveExitKey({ account, proxy, profile, device }) }
  }

  function queueKeyForAccount(account, task) {
    if (account?.runtimeKind === 'device' && (account?.deviceId || task?.deviceId)) {
      return `device:${account.deviceId || task.deviceId}`
    }
    if (task?.runtimeKind === 'device' && task?.deviceId) {
      return `device:${task.deviceId}`
    }
    return `account:${task?.accountId || account?.id || '__default__'}`
  }

  async function stageMedia(input = {}) {
    return mediaStore.stageMedia(input)
  }

  async function stageMediaBytes(input = {}) {
    return mediaStore.stageMediaBytes(input)
  }

  async function openMediaPreview(sha256) {
    return mediaStore.openMediaPreview(sha256)
  }

  async function createDraft(input = {}, { caller = 'agent' } = {}) {
    const platform = normalizePlatformId(input.platform || '')
    const adapter = adapters.get(platform)
    const ids = Array.isArray(input.accountIds) ? input.accountIds.map(String).filter(Boolean) : []
    if (ids.length === 0) {
      throw new SocialError('invalid-input', 'At least one accountId is required')
    }

    const ctxData = await loadRuntimeContext()
    const selectedAccounts = ids.map((id) => {
      const acc = ctxData.accountsById.get(id)
      if (!acc) throw new SocialError('not-found', `Account "${id}" not found`)
      if (acc.platform !== platform) {
        throw new SocialError('invalid-input', `Account "${acc.handle}" (${acc.platform}) does not match publish platform "${platform}"`)
      }
      if (acc.status === 'archived') {
        throw new SocialError('conflict', `Archived account "${acc.handle}" cannot be used for publishing`)
      }
      assertAccountAgentUsable(acc, caller)
      const { exitKey } = resolveProxyForAccount(acc, ctxData)
      return {
        ...acc,
        exitKey,
        studioUrl: adapter.studioUrl,
      }
    })

    const media = await mediaStore.resolveMediaItems({
      mediaHashes: input.mediaHashes,
      mediaPaths: input.mediaPaths,
    })

    const hasCoverInput = Boolean(input.coverHash || input.coverPath)
    let cover = null
    if (hasCoverInput) {
      const resolvedCoverList = await mediaStore.resolveMediaItems({
        mediaHashes: input.coverHash ? [input.coverHash] : [],
        mediaPaths: input.coverPath ? [input.coverPath] : [],
      })
      cover = resolvedCoverList[0] || null
      if (cover && cover.kind !== 'image') {
        throw new SocialError('media-invalid', 'Video cover must be an image file (JPG, PNG, or WebP)')
      }
    }

    return recordsStore.create({
      platform,
      title: input.title,
      caption: input.caption,
      tags: input.tags,
      visibility: input.visibility,
      headless: input.headless,
      autoClose: input.autoClose,
      mode: input.mode,
      media,
      coverMode: input.coverMode,
      cover,
      accounts: selectedAccounts,
    })
  }

  async function executeTaskPreflight({ recordId, record, task, adapter, ctxData, caller, surfaceOnAuth = true, passStatus = 'preflight' }) {
    const account = ctxData.accountsById.get(task.accountId)
    if (!account) {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode: 'not-found',
        message: 'Account record no longer exists',
      })
      return { passed: false, record: res.record, account: null, profile: null, exitKey: task.exitKey }
    }
    assertAccountAgentUsable(account, caller)

    const { profile: resolvedProfile, proxy, device, exitKey } = resolveProxyForAccount(account, ctxData)
    if (account.runtimeKind === 'device') {
      let devRes
      try {
        devRes = await preflightDeviceTask({
          account,
          device,
          allAccounts: ctxData.accounts,
          allDevices: ctxData.devices || [],
          deviceDriver,
          riskController,
          exitKey,
          adapter,
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const code = err instanceof SocialError ? err.code : 'device-offline'
        devRes = { ok: false, status: 'failed', reasonCode: code, studioUrl: adapter.studioUrl, message: msg }
      }
      const rawStatus = devRes.status || (devRes.ok ? 'preflight' : 'failed')
      const status = rawStatus === 'preflight' ? passStatus : rawStatus
      const res = await recordsStore.updateTask(recordId, task.id, {
        status,
        reasonCode: devRes.reasonCode || null,
        exitKey,
        studioUrl: devRes.studioUrl || adapter.studioUrl,
        message: devRes.message || 'Device preflight passed',
        ...(status === 'queued' && rawStatus === 'preflight' ? { historyDetail: 'publish_now_preflight_passed' } : {}),
      })
      return { passed: rawStatus === 'preflight', status, record: res.record, account, profile: null, device, exitKey }
    }

    const profile = resolvedProfile || (account.profileId ? { id: account.profileId } : null)

    if (!profile) {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode: 'profile-required',
        exitKey,
        message: 'Bind an isolated fingerprint browser profile before publishing.',
      })
      return { passed: false, record: res.record, account, profile: null, device: null, exitKey }
    }

    const consistency = evaluateAccountConsistency({
      account,
      profile,
      proxy,
      allAccounts: ctxData.accounts,
      allProxies: ctxData.proxies,
    })
    if (consistency.level === 'high') {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode: 'consistency-high-risk',
        exitKey,
        message: consistency.warnings.join('; ') || 'High anti-association consistency risk blocked preflight.',
      })
      return { passed: false, record: res.record, account, profile, exitKey }
    }

    const riskGate = await riskController.checkPreflight({ account, exitKey })
    if (!riskGate.allowed) {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode: riskGate.code,
        exitKey,
        message: riskGate.reason,
      })
      return { passed: false, record: res.record, account, profile, exitKey }
    }

    let sessionRes
    try {
      sessionRes = await adapter.inspectSession({ driver, account, profile, record })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const code = err instanceof SocialError ? err.code : 'runtime-unavailable'
      sessionRes = { ok: false, status: 'failed', reasonCode: code, studioUrl: adapter.studioUrl, message: msg }
    }
    const rawStatus = sessionRes.status || (sessionRes.ok ? 'preflight' : 'failed')
    const status = rawStatus === 'preflight' ? passStatus : rawStatus
    if (surfaceOnAuth && status === 'needs_human_auth') {
      await surfaceBrowserForHumanAuth(profile)
    }
    const res = await recordsStore.updateTask(recordId, task.id, {
      status,
      reasonCode: sessionRes.reasonCode || null,
      exitKey,
      studioUrl: sessionRes.studioUrl || adapter.studioUrl,
      message: sessionRes.message || 'Preflight passed',
      ...(status === 'queued' && rawStatus === 'preflight' ? { historyDetail: 'publish_now_preflight_passed' } : {}),
    })
    return { passed: rawStatus === 'preflight', status, record: res.record, account, profile, exitKey }
  }

  async function finalizeTaskSubmitOutcome({ recordId, task, account, exitKey, adapter, outcome }) {
    if (outcome.status === 'published') {
      await riskController.recordWriteSuccess({ accountId: account.id, exitKey, detail: `published:${recordId}` })
    } else if (outcome.status === 'failed') {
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
      message: outcome.message || null,
    })
    return { record: updated.record, nextStatus }
  }

  async function runPreflight({ recordId, taskId, caller = 'agent' } = {}) {
    const record = await recordsStore.getById(recordId)
    if (!record) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    const adapter = adapters.get(record.platform)
    const ctxData = await loadRuntimeContext()
    const targets = selectTargetTasks(record, taskId)
    const explicitSingleTask = Boolean(taskId)

    let latestRecord = record
    for (const task of targets) {
      if (task.status === 'uncertain' || task.ambiguousAfterSubmit) {
        if (explicitSingleTask) {
          throw new SocialError(
            'uncertain-locked',
            `Task "${task.id}" is in uncertain state and cannot run preflight until manually verified`,
          )
        }
        continue
      }
      if (task.status === 'published' || task.status === 'cancelled' || ACTIVE_PUBLISH_STATUSES.has(task.status)) {
        if (explicitSingleTask) {
          throw new SocialError('conflict', `Task "${task.id}" is in state "${task.status}" and cannot run preflight`)
        }
        continue
      }
      const step = await executeTaskPreflight({ recordId, record, task, adapter, ctxData, caller })
      latestRecord = step.record
    }
    return latestRecord
  }

  async function injectDraft({ recordId, taskId, caller = 'agent' } = {}) {
    const record = await recordsStore.getById(recordId)
    if (!record) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    const adapter = adapters.get(record.platform)
    const ctxData = await loadRuntimeContext()
    const targets = selectTargetTasks(record, taskId)
    const explicitSingleTask = Boolean(taskId)

    let latestRecord = record
    for (const task of targets) {
      if (task.status === 'uncertain' || task.ambiguousAfterSubmit) {
        if (explicitSingleTask) {
          throw new SocialError('uncertain-locked', `Task "${task.id}" is uncertain and locked against automatic re-injection`)
        }
        continue
      }
      if (task.status === 'published' || task.status === 'cancelled' || ACTIVE_PUBLISH_STATUSES.has(task.status)) {
        if (explicitSingleTask) {
          throw new SocialError('conflict', `Task "${task.id}" is in state "${task.status}" and cannot be re-injected`)
        }
        continue
      }
      const account = ctxData.accountsById.get(task.accountId)
      if (!account) throw new SocialError('not-found', `Account "${task.accountId}" not found`)
      assertAccountAgentUsable(account, caller)
      const { profile: resolvedProfile, device } = resolveProxyForAccount(account, ctxData)
      const isDevice = account.runtimeKind === 'device'
      const profile = !isDevice ? (resolvedProfile || (account.profileId ? { id: account.profileId } : null)) : null
      if (!isDevice && !profile) throw new SocialError('invalid-input', `Account "${account.handle}" has no bound browser profile`)
      if (isDevice && !device) throw new SocialError('invalid-input', `Account "${account.handle}" has no bound local iOS device`)

      await recordsStore.updateTask(recordId, task.id, { status: 'inject', historyDetail: 'inject_started' })
      let outcome
      try {
        outcome = isDevice
          ? await prepareDevicePublish({ account, device, record, mediaStore, deviceDriver, adapter, logger })
          : await adapter.injectDraft({ driver, account, profile, record, task })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const code = err instanceof SocialError ? err.code : 'runtime-unavailable'
        outcome = { ok: false, status: 'failed', reasonCode: code, studioUrl: adapter.studioUrl, message: msg }
      }
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: outcome.status || (outcome.ok ? 'awaiting_confirm' : 'failed'),
        reasonCode: outcome.reasonCode || null,
        studioUrl: outcome.studioUrl || adapter.studioUrl,
        message: outcome.message || 'Draft prepared in Creator Studio; awaiting single-click confirmation.',
      })
      if (!isDevice && res.task?.status === 'needs_human_auth') {
        await surfaceBrowserForHumanAuth(profile)
      }
      latestRecord = res.record
    }
    return latestRecord
  }

  async function rollbackUnfinishedClaims(recordId, claimed, historyDetail) {
    for (const entry of claimed) {
      if (entry.done) continue
      const tId = entry.taskId || entry.task?.id || entry.item?.task?.id
      if (!tId) continue
      await recordsStore.updateTask(recordId, tId, (prev) => (
        prev.status === 'queued' || prev.status === 'submitting'
          ? { status: entry.prevStatus, historyDetail }
          : {}
      )).catch(() => {})
    }
  }

  async function executeSingleConfirmTask({ recordId, task, account, profile, device, exitKey, adapter, effectiveRecord, shouldAutoClose, publishedUrl, caller = 'agent' }) {
    let outcome = null
    let submitAttempted = false
    const isDevice = account?.runtimeKind === 'device'
    const currentRec = await recordsStore.getById(recordId).catch(() => null)
    const freshTask = currentRec?.tasks?.find((t) => t.id === task.id) || task
    if (freshTask.status === 'uncertain' || freshTask.ambiguousAfterSubmit) {
      throw new SocialError('uncertain-locked', `Task "${task.id}" is uncertain and locked against submission`)
    }
    if (freshTask.status === 'published' || freshTask.status === 'cancelled') {
      return currentRec || null
    }
    let effectiveAccount = account
    if (caller === 'agent') {
      try {
        effectiveAccount = await accountsStore.getById(task.accountId)
      } catch (err) {
        if (!(err instanceof SocialError && err.code === 'not-found')) throw err
        effectiveAccount = null
      }
      if (!effectiveAccount) {
        throw new SocialError('not-found', `Account "${task.accountId}" not found`)
      }
      assertAccountAgentUsable(effectiveAccount, caller)
    }
    let finalStatus = freshTask.status
    try {
      const slot = await riskController.acquireWriteSlot({ account: effectiveAccount, taskId: task.id, exitKey })
      try {
        submitAttempted = true
        finalStatus = 'uncertain'
        await recordsStore.updateTask(recordId, task.id, { status: 'submitting', historyDetail: 'single_click_submit' })
        try {
          outcome = isDevice
            ? await confirmDevicePublish({ account: effectiveAccount, device, deviceDriver, adapter, publishedUrl })
            : await adapter.submitDraft({ driver, account: effectiveAccount, profile, record: effectiveRecord, task })
        } catch (err) {
          const clicked = Boolean(
            err && typeof err === 'object' && ('clickDispatched' in err ? err.clickDispatched : 'ambiguousAfterSubmit' in err ? err.ambiguousAfterSubmit : false),
          )
          const msg = err instanceof Error ? err.message : String(err)
          logger?.warn?.('omnimux-social: adapter submitDraft threw unexpectedly', { error: msg, clicked })
          outcome = clicked
            ? {
                ok: false,
                status: 'uncertain',
                reasonCode: 'post_submit_error',
                studioUrl: adapter.studioUrl,
                ambiguousAfterSubmit: true,
                message: `Publish state became uncertain after single-click submit: ${msg}`,
              }
            : {
                ok: false,
                status: 'failed',
                reasonCode: err instanceof SocialError ? err.code : 'submit-failed',
                studioUrl: adapter.studioUrl,
                ambiguousAfterSubmit: false,
                message: msg,
              }
        }
      } finally {
        slot.release()
      }

      const finalized = await finalizeTaskSubmitOutcome({
        recordId,
        task,
        account: effectiveAccount,
        exitKey,
        adapter,
        outcome,
      })
      finalStatus = finalized.nextStatus
      if (!isDevice && finalStatus === 'needs_human_auth') {
        await surfaceBrowserForHumanAuth(profile)
      }
      return finalized.record
    } finally {
      if (submitAttempted) {
        if (
          !isDevice &&
          shouldAutoClose &&
          finalStatus !== 'needs_human_auth' &&
          outcome?.reasonCode !== 'manual_studio_confirmation_required' &&
          profile?.id &&
          typeof driver?.stopProfile === 'function'
        ) {
          await driver.stopProfile({ id: profile.id }).catch((err) => {
            logger?.warn?.('omnimux-social: confirmPublish autoClose warning', { profileId: profile.id, error: err?.message })
          })
        }
        notifyPublishedAccount({ status: finalStatus, account: effectiveAccount, recordId, taskId: task.id })
      }
    }
  }

  function runQueuedTaskWithFailureGuard({ recordId, taskId, studioUrl, fallbackCode, runner }) {
    return runner().catch(async (err) => {
      const msg = err instanceof Error ? err.message : String(err)
      const code = err instanceof SocialError ? err.code : fallbackCode
      await recordsStore.updateTask(recordId, taskId, {
        status: 'failed',
        reasonCode: code,
        studioUrl,
        message: msg,
      }).catch((persistErr) => {
        logger?.warn?.('omnimux-social: failed to persist queued task error', {
          recordId,
          taskId,
          error: persistErr instanceof Error ? persistErr.message : String(persistErr),
        })
      })
      return null
    })
  }

  async function confirmPublish({ recordId, taskId, confirm, autoClose, headless, async = false, publishedUrl, caller = 'agent' } = {}) {
    if (confirm !== true) {
      throw new SocialError('confirmation-required', 'Final single-click publish requires explicit confirm: true')
    }
    const record = await recordsStore.getById(recordId)
    if (!record) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    const effectiveRecord = headless !== undefined ? { ...record, headless: headless !== false } : record
    const shouldAutoClose = (autoClose ?? record.autoClose) !== false
    const adapter = adapters.get(record.platform)
    const ctxData = await loadRuntimeContext()
    const targets = selectTargetTasks(record, taskId)

    const prepared = []
    for (const task of targets) {
      if (task.status === 'uncertain' || task.ambiguousAfterSubmit) {
        throw new SocialError('uncertain-locked', `Task "${task.id}" is uncertain and must be manually resolved before any action`)
      }
      if (task.status === 'published') continue
      if (task.status !== 'awaiting_confirm') {
        throw new SocialError('conflict', `Task "${task.id}" is in "${task.status}" stage; inject draft before confirm_publish`)
      }
      const account = ctxData.accountsById.get(task.accountId)
      if (!account) throw new SocialError('not-found', `Account "${task.accountId}" not found`)
      assertAccountAgentUsable(account, caller)
      const { profile: resolvedProfile, device, exitKey: resolvedExitKey } = resolveProxyForAccount(account, ctxData)
      const profile = account.runtimeKind !== 'device' ? (resolvedProfile || (account.profileId ? { id: account.profileId } : null)) : null
      const exitKey = resolvedExitKey !== 'direct:local' ? resolvedExitKey : (task.exitKey || resolvedExitKey)
      prepared.push({ task, account, profile, device, exitKey })
    }

    if (prepared.length === 0) return record

    const claimed = []
    let latestRecord = record
    try {
      for (const item of prepared) {
        const res = await recordsStore.updateTask(recordId, item.task.id, (prev) => {
          if (prev.status === 'uncertain' || prev.ambiguousAfterSubmit) {
            throw new SocialError('uncertain-locked', `Task "${prev.id}" is uncertain and must be manually resolved before any action`)
          }
          if (prev.status !== 'awaiting_confirm') {
            throw new SocialError('conflict', `Task "${prev.id}" is in "${prev.status}" stage; inject draft before confirm_publish`)
          }
          if (async === true) {
            return {
              status: 'queued',
              reasonCode: null,
              message: 'Queued for background single-click publish',
              historyDetail: 'queued_confirm_publish',
            }
          }
          return {
            status: 'submitting',
            reasonCode: null,
            message: 'Starting single-click publish',
            historyDetail: 'sync_confirm_publish_claim',
          }
        })
        claimed.push({ item, prevStatus: item.task.status, done: false })
        latestRecord = res.record
      }
    } catch (claimErr) {
      await rollbackUnfinishedClaims(recordId, claimed, 'rollback_confirm_claim')
      throw claimErr
    }

    if (async === true) {
      for (const entry of claimed) {
        const item = entry.item
        enqueueExecutionJob(queueKeyForAccount(item.account, item.task), () =>
          runQueuedTaskWithFailureGuard({
            recordId,
            taskId: item.task.id,
            studioUrl: adapter.studioUrl,
            fallbackCode: 'confirm-publish-failed',
            runner: () =>
              executeSingleConfirmTask({
                recordId,
                task: item.task,
                account: item.account,
                profile: item.profile,
                device: item.device,
                exitKey: item.exitKey,
                adapter,
                effectiveRecord,
                shouldAutoClose,
                publishedUrl,
                caller,
              }),
          }),
        )
      }
      return latestRecord
    }

    try {
      for (const entry of claimed) {
        const item = entry.item
        latestRecord = await executeSingleConfirmTask({
          recordId,
          task: item.task,
          account: item.account,
          profile: item.profile,
          device: item.device,
          exitKey: item.exitKey,
          adapter,
          effectiveRecord,
          shouldAutoClose,
          publishedUrl,
          caller,
        })
        entry.done = true
      }
      return latestRecord
    } catch (err) {
      await rollbackUnfinishedClaims(recordId, claimed, 'rollback_sync_confirm_failure')
      throw err
    }
  }

  async function executeSinglePublishNowTask({ baseRecord, task, effectiveRecord, adapter, ctxData, caller }) {
    let profile = null
    let device = null
    let isDevice = false
    let cdpSession = null
    let lastStatus = task.status
    let handoffMode = null
    let reasonCode = null

    try {
      const runtimeCtx = ctxData || (await loadRuntimeContext())
      const pre = await executeTaskPreflight({
        recordId: baseRecord.id,
        record: effectiveRecord,
        task,
        adapter,
        ctxData: runtimeCtx,
        caller,
        surfaceOnAuth: false,
        passStatus: 'queued',
      })
      let latestRecord = pre.record
      profile = pre.profile
      device = pre.device || null
      isDevice = pre.account?.runtimeKind === 'device'
      lastStatus = pre.status || 'failed'
      if (!pre.passed) return latestRecord

      if (!isDevice && typeof driver?.openCdpPage === 'function' && profile?.id) {
        cdpSession = await driver.openCdpPage({
          profileId: profile.id,
          background: effectiveRecord.headless !== false,
          urlHint: adapter.urlHint || adapter.platform,
        }).catch((err) => {
          logger?.warn?.('omnimux-social: publishNow openCdpPage unavailable', { error: err?.message })
          return null
        })
      }

      await recordsStore.updateTask(baseRecord.id, task.id, { status: 'inject', historyDetail: 'publish_now_inject' })
      let injectOutcome
      try {
        injectOutcome = isDevice
          ? await prepareDevicePublish({
              account: pre.account,
              device,
              record: effectiveRecord,
              mediaStore,
              deviceDriver,
              adapter,
              logger,
            })
          : await adapter.injectDraft({
              driver,
              account: pre.account,
              profile,
              record: effectiveRecord,
              task,
              cdpSession,
            })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const code = err instanceof SocialError ? err.code : 'inject-failed'
        injectOutcome = { ok: false, status: 'failed', reasonCode: code, studioUrl: adapter.studioUrl, message: msg }
      }
      handoffMode = injectOutcome?.handoffMode || null
      const injectNextStatus = injectOutcome.status || (injectOutcome.ok ? 'awaiting_confirm' : 'failed')
      const injectedStep = await recordsStore.updateTask(baseRecord.id, task.id, {
        status: injectNextStatus,
        reasonCode: injectOutcome.reasonCode || null,
        studioUrl: injectOutcome.studioUrl || adapter.studioUrl,
        message: injectOutcome.message || 'Draft prepared in Creator Studio.',
      })
      latestRecord = injectedStep.record
      lastStatus = injectNextStatus
      reasonCode = injectOutcome.reasonCode || null
      if (injectNextStatus !== 'awaiting_confirm') return latestRecord
      if (injectOutcome?.injected === false || handoffMode === 'browser_assisted' || handoffMode === 'device_assisted') return latestRecord

      const exitKey = pre.exitKey !== 'direct:local' ? pre.exitKey : (task.exitKey || pre.exitKey)
      const slot = await riskController.acquireWriteSlot({ account: pre.account, taskId: task.id, exitKey })
      let submitOutcome
      try {
        await recordsStore.updateTask(baseRecord.id, task.id, { status: 'submitting', historyDetail: 'publish_now_submit' })
        try {
          submitOutcome = await adapter.submitDraft({
            driver,
            account: pre.account,
            profile,
            record: effectiveRecord,
            task,
            cdpSession,
          })
        } catch (err) {
          const clicked = Boolean(
            err && typeof err === 'object' && ('clickDispatched' in err ? err.clickDispatched : 'ambiguousAfterSubmit' in err ? err.ambiguousAfterSubmit : false),
          )
          const msg = err instanceof Error ? err.message : String(err)
          submitOutcome = clicked
            ? { ok: false, status: 'uncertain', reasonCode: 'post_submit_error', studioUrl: adapter.studioUrl, ambiguousAfterSubmit: true, message: `Publish state became uncertain after click: ${msg}` }
            : { ok: false, status: 'failed', reasonCode: 'submit-failed', studioUrl: adapter.studioUrl, ambiguousAfterSubmit: false, message: msg }
        }
      } finally {
        slot.release()
      }

      reasonCode = submitOutcome.reasonCode || null
      const finalized = await finalizeTaskSubmitOutcome({
        recordId: baseRecord.id,
        task,
        account: pre.account,
        exitKey,
        adapter,
        outcome: submitOutcome,
      })
      latestRecord = finalized.record
      lastStatus = finalized.nextStatus
      return latestRecord
    } finally {
      if (!isDevice && lastStatus === 'needs_human_auth') {
        await surfaceBrowserForHumanAuth(profile, cdpSession)
      }
      await cdpSession?.dispose?.().catch(() => {})
      if (
        !isDevice &&
        effectiveRecord.autoClose !== false &&
        lastStatus !== 'needs_human_auth' &&
        handoffMode !== 'browser_assisted' &&
        reasonCode !== 'manual_studio_confirmation_required' &&
        profile?.id &&
        typeof driver?.stopProfile === 'function'
      ) {
        await driver.stopProfile({ id: profile.id }).catch((err) => {
          logger?.warn?.('omnimux-social: publishNow autoClose warning', { profileId: profile.id, error: err?.message })
        })
      }
      notifyPublishedAccount({ status: lastStatus, account: { id: task.accountId, platform: baseRecord.platform }, recordId: baseRecord.id, taskId: task.id })
    }
  }

  /**
   * Single-call background/headless workflow (`preflight -> inject -> single-click submit -> verify -> auto-close`).
   */
  async function publishNow({
    recordId,
    taskId,
    confirm,
    headless,
    autoClose,
    async = false,
    caller = 'agent',
    ...draftInput
  } = {}) {
    if (confirm !== true) {
      throw new SocialError('confirmation-required', 'Direct publishNow requires explicit confirm: true')
    }
    const baseRecord = recordId
      ? await recordsStore.getById(recordId)
      : await createDraft({ ...draftInput, headless: headless !== false, autoClose: autoClose !== false }, { caller })
    if (!baseRecord) throw new SocialError('not-found', `Publish record "${recordId}" not found`)

    const effectiveRecord = {
      ...baseRecord,
      headless: headless !== undefined ? headless !== false : baseRecord.headless !== false,
      autoClose: autoClose !== undefined ? autoClose !== false : baseRecord.autoClose !== false,
    }
    const adapter = adapters.get(baseRecord.platform)
    const targets = selectTargetTasks(baseRecord, taskId)
    const eligibleTargets = []

    for (const task of targets) {
      if (task.status === 'uncertain' || task.ambiguousAfterSubmit) {
        throw new SocialError('uncertain-locked', `Task "${task.id}" is uncertain and locked against automatic publishing`)
      }
      if (task.status === 'published') continue
      if (ACTIVE_PUBLISH_STATUSES.has(task.status) || task.status === 'cancelled') {
        throw new SocialError('conflict', `Task "${task.id}" is in "${task.status}" stage and cannot publishNow`)
      }
      eligibleTargets.push(task)
    }

    if (eligibleTargets.length === 0) return baseRecord

    const ctxData = async === true ? null : await loadRuntimeContext()
    const accountsById = ctxData
      ? ctxData.accountsById
      : new Map((await accountsStore.list()).map((a) => [a.id, a]))
    for (const task of eligibleTargets) {
      const account = accountsById.get(task.accountId)
      if (!account) {
        throw new SocialError('not-found', `Account "${task.accountId}" not found`)
      }
      assertAccountAgentUsable(account, caller)
    }

    const claimed = []
    let latestRecord = baseRecord
    try {
      for (const task of eligibleTargets) {
        const claimedRes = await recordsStore.updateTask(baseRecord.id, task.id, (prev) => {
          if (prev.status === 'uncertain' || prev.ambiguousAfterSubmit) {
            throw new SocialError('uncertain-locked', `Task "${prev.id}" is uncertain and locked against automatic publishing`)
          }
          if (prev.status === 'published' || ACTIVE_PUBLISH_STATUSES.has(prev.status) || prev.status === 'cancelled') {
            throw new SocialError('conflict', `Task "${prev.id}" is in "${prev.status}" stage and cannot publishNow`)
          }
          return {
            status: 'queued',
            reasonCode: null,
            message: async === true ? 'Queued for background publishing' : 'Starting publish workflow',
            historyDetail: async === true ? 'queued_publish_now' : 'sync_publish_now_claim',
          }
        })
        claimed.push({ task, prevStatus: task.status, done: false })
        latestRecord = claimedRes.record
      }
    } catch (claimErr) {
      await rollbackUnfinishedClaims(baseRecord.id, claimed, 'rollback_publish_claim')
      throw claimErr
    }

    if (async === true) {
      for (const entry of claimed) {
        const queuedAcc = accountsById.get(entry.task.accountId)
        enqueueExecutionJob(queueKeyForAccount(queuedAcc, entry.task), () =>
          runQueuedTaskWithFailureGuard({
            recordId: baseRecord.id,
            taskId: entry.task.id,
            studioUrl: adapter.studioUrl,
            fallbackCode: 'publish-failed',
            runner: () =>
              executeSinglePublishNowTask({
                baseRecord,
                task: entry.task,
                effectiveRecord,
                adapter,
                ctxData: null,
                caller,
              }),
          }),
        )
      }
      return latestRecord
    }

    try {
      for (const entry of claimed) {
        latestRecord = await executeSinglePublishNowTask({
          baseRecord,
          task: entry.task,
          effectiveRecord,
          adapter,
          ctxData,
          caller,
        })
        entry.done = true
      }
      return latestRecord
    } catch (err) {
      await rollbackUnfinishedClaims(baseRecord.id, claimed, 'rollback_sync_publish_failure')
      throw err
    }
  }

  async function retryTask({ recordId, taskId, caller = 'agent' } = {}) {
    const record = await recordsStore.getById(recordId)
    if (!record) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    const task = record.tasks.find((t) => t.id === taskId)
    if (!task) throw new SocialError('not-found', `Publish task "${taskId}" not found`)
    if (!isRetryableTask(task)) {
      throw new SocialError(
        task.status === 'uncertain' || task.ambiguousAfterSubmit ? 'uncertain-locked' : 'conflict',
        task.status === 'uncertain' || task.ambiguousAfterSubmit
          ? `Task "${taskId}" is in uncertain state (isRetryableTask=false); verify in Creator Studio and call resolve_uncertain instead of retrying`
          : `Task "${taskId}" in state "${task.status}" is not retryable`,
      )
    }
    const ctxData = await loadRuntimeContext()
    const account = ctxData.accountsById.get(task.accountId)
    if (account) assertAccountAgentUsable(account, caller)

    await recordsStore.updateTask(recordId, taskId, {
      status: 'draft',
      reasonCode: null,
      message: 'Queued for clean preflight retry',
    })
    return runPreflight({ recordId, taskId, caller })
  }

  async function resolveUncertain({ recordId, taskId, resolution, reason, confirm, caller = 'agent' } = {}) {
    if (confirm !== true) {
      throw new SocialError('confirmation-required', 'Resolving an uncertain task requires explicit confirm: true')
    }
    if (resolution !== 'confirmed_published' && resolution !== 'confirmed_not_published') {
      throw new SocialError('invalid-input', 'resolution must be "confirmed_published" or "confirmed_not_published"')
    }
    const record = await recordsStore.getById(recordId)
    if (!record) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    const task = record.tasks.find((t) => t.id === taskId)
    if (!task) throw new SocialError('not-found', `Publish task "${taskId}" not found`)
    if (task.status !== 'uncertain') {
      throw new SocialError('conflict', `Task "${taskId}" is "${task.status}", not uncertain`)
    }
    if (caller === 'agent') {
      let account = null
      try {
        account = await accountsStore.getById(task.accountId)
      } catch (err) {
        if (!(err instanceof SocialError && err.code === 'not-found')) throw err
      }
      if (account) assertAccountAgentUsable(account, caller)
    }

    const nextStatus = resolution === 'confirmed_published' ? 'published' : 'failed'
    if (resolution === 'confirmed_published') {
      await riskController.recordWriteSuccess({
        accountId: task.accountId,
        exitKey: task.exitKey,
        detail: `human_resolved_published:${record.id}`,
      })
    }

    const updated = await recordsStore.updateTask(recordId, taskId, {
      status: nextStatus,
      ambiguousAfterSubmit: false,
      humanResolution: {
        resolution,
        reason: typeof reason === 'string' && reason.trim() ? reason.trim() : resolution,
        at: new Date().toISOString(),
      },
      reasonCode: resolution,
      message: typeof reason === 'string' && reason.trim() ? reason.trim() : `Manually verified as ${resolution}`,
    })
    return updated.record
  }

  async function listRecords(query = {}) {
    return recordsStore.list(query)
  }

  async function getRecord(recordId) {
    const rec = await recordsStore.getById(recordId)
    if (!rec) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    return rec
  }

  async function deleteRecord({ recordId, confirm, caller = 'agent' } = {}) {
    if (confirm !== true) {
      throw new SocialError('confirmation-required', 'Deleting a publish record requires explicit confirm: true')
    }
    const existing = await recordsStore.getById(recordId)
    if (!existing) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    if ((existing.tasks || []).some((t) => ACTIVE_PUBLISH_STATUSES.has(t.status))) {
      throw new SocialError('conflict', 'Cannot delete publish record while tasks are queued or active')
    }
    if (caller === 'agent') {
      const accountsById = new Map((await accountsStore.list()).map((a) => [a.id, a]))
      for (const task of existing.tasks || []) {
        const account = accountsById.get(task.accountId)
        if (account) assertAccountAgentUsable(account, caller)
      }
    }
    const removed = await recordsStore.remove(recordId)
    return { ok: true, deleted: recordId, record: removed }
  }

  async function dispose({ waitMs = 0 } = {}) {
    disposed = true
    const pending = Promise.allSettled([...activeJobs])
    if (waitMs > 0 && activeJobs.size > 0) {
      await Promise.race([pending, new Promise((resolve) => setTimeout(resolve, waitMs))])
      return
    }
    await pending
  }

  function getSummaryFromRecords(records = []) {
    let awaitingConfirm = 0
    let uncertain = 0
    let needsHumanAuth = 0
    let published = 0
    for (const r of records) {
      for (const t of r.tasks || []) {
        if (t.status === 'awaiting_confirm') awaitingConfirm += 1
        else if (t.status === 'uncertain') uncertain += 1
        else if (t.status === 'needs_human_auth') needsHumanAuth += 1
        else if (t.status === 'published') published += 1
      }
    }
    return {
      recordsTotal: records.length,
      awaitingConfirm,
      uncertain,
      needsHumanAuth,
      published,
    }
  }

  return {
    adapters,
    stageMedia,
    stageMediaBytes,
    openMediaPreview,
    listRecords,
    getRecord,
    createDraft,
    runPreflight,
    injectDraft,
    confirmPublish,
    publishNow,
    retryTask,
    resolveUncertain,
    deleteRecord,
    getSummaryFromRecords,
    dispose,
  }
}
