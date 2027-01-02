import { assertAccountAgentUsable, assertDevicesAgentUsable } from '../accounts/permission.js'
import { SocialError } from '../errors.js'
import { evaluateAccountConsistency } from '../engine/consistency.js'
import { prepareDevicePublish, preflightDeviceTask } from './device-runner.js'
import {
  ACTIVE_PUBLISH_STATUSES,
  buildTaskLabel,
  isAccountLoginConfirmedInvalid,
  resolveProxyForAccount,
  selectTargetTasks,
} from './orchestrator-runtime.js'

/**
 * Create the preflight and draft-injection stage coordinator for publish tasks.
 */
export function createPreflightInjectStage({
  runtime,
  adapters,
  driver,
  deviceDriver = null,
  mediaStore = null,
  recordsStore,
  riskController,
  logger,
}) {
  async function executeTaskPreflight({
    recordId,
    record,
    task,
    adapter,
    ctxData,
    caller,
    surfaceOnAuth = true,
    passStatus = 'preflight',
    probeExternalWindow = false,
  }) {
    const account = ctxData.accountsById.get(task.accountId)
    if (!account) {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode: 'not-found',
        message: 'Account record no longer exists',
      })
      runtime.emitProgress({ record: res.record, task, status: 'failed', phase: 'preflight', detail: 'Account record no longer exists' })
      return { passed: false, record: res.record, account: null, profile: null, exitKey: task.exitKey }
    }
    assertAccountAgentUsable(account, caller)
    if (caller === 'agent' && account.deviceId) {
      assertDevicesAgentUsable(ctxData.accounts, [account.deviceId], caller)
    }
    if (account.status === 'paused' || account.status === 'archived') {
      const reasonCode = account.status === 'archived' ? 'account_archived' : 'account_paused'
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode,
        message: `Account "${account.handle}" is ${account.status} and cannot run publish tasks.`,
      })
      runtime.emitProgress({ record: res.record, task, status: 'failed', phase: 'preflight', detail: res.task?.message || '' })
      return { passed: false, status: 'failed', record: res.record, account, profile: null, exitKey: task.exitKey }
    }
    if (isAccountLoginConfirmedInvalid(account)) {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'needs_human_auth',
        reasonCode: 'account_login_invalid',
        message: `Account "${account.handle}" login state is "${account.loginState}"; re-authenticate before publishing.`,
      })
      runtime.emitProgress({ record: res.record, task, status: 'needs_human_auth', phase: 'preflight', detail: res.task?.message || '' })
      return { passed: false, status: 'needs_human_auth', record: res.record, account, profile: null, exitKey: task.exitKey }
    }

    const { profile: resolvedProfile, proxy, device, exitKey } = resolveProxyForAccount(account, ctxData)
    if (account.runtimeKind === 'device') {
      const devStep = await preflightDeviceTask({
        account,
        device,
        allAccounts: ctxData.accounts,
        allDevices: ctxData.devices || [],
        deviceDriver,
        riskController,
        exitKey,
        adapter,
      })
      const rawStatus = devStep.status || (devStep.ok ? 'preflight' : 'failed')
      const status = rawStatus === 'preflight' ? passStatus : rawStatus
      const res = await recordsStore.updateTask(recordId, task.id, {
        status,
        handoffMode: 'device_assisted',
        reasonCode: devStep.reasonCode || null,
        exitKey,
        studioUrl: devStep.studioUrl || adapter.studioUrl,
        message: devStep.message || '本地 iOS 设备预检完成',
        ...(status === 'queued' && rawStatus === 'preflight' ? { historyDetail: 'publish_now_preflight_passed' } : {}),
      })
      if (status === 'failed' || status === 'needs_human_auth' || status === 'queued') {
        runtime.emitProgress({
          record: res.record,
          task: { ...task, status },
          status,
          phase: status === 'queued' ? 'queued' : 'preflight',
          detail: devStep.message || '',
        })
      }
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
      runtime.emitProgress({ record: res.record, task, status: 'failed', phase: 'preflight', detail: res.task?.message || '' })
      return { passed: false, record: res.record, account, profile: null, exitKey }
    }

    const consistency = evaluateAccountConsistency({
      account,
      accounts: ctxData.accounts,
      profiles: ctxData.profiles,
      proxies: ctxData.proxies,
      devices: ctxData.devices || [],
    })
    if (consistency.level === 'high') {
      const highMessages = Array.isArray(consistency.checks)
        ? consistency.checks.filter((c) => c?.level === 'high' && c.message).map((c) => c.message)
        : []
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode: 'consistency-high-risk',
        exitKey,
        message: highMessages.join('; ') || 'High anti-association consistency risk blocked preflight.',
      })
      runtime.emitProgress({ record: res.record, task, status: 'failed', phase: 'preflight', detail: res.task?.message || '' })
      return { passed: false, record: res.record, account, profile, exitKey }
    }

    const activeFarm = ctxData.activeFarmByProfileId?.get(profile.id) || null
    const coldStartOverridden = caller === 'ui' && record?.overrideColdStartLock === true
    if (ctxData.farmsLoadError && !coldStartOverridden) {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode: 'cold_start_farm_lock',
        exitKey,
        message: `Unable to verify warmup farm cold-start lock (fail-closed): ${ctxData.farmsLoadError}`,
      })
      runtime.emitProgress({ record: res.record, task, status: 'failed', phase: 'preflight', detail: res.task?.message || '' })
      return { passed: false, record: res.record, account, profile, exitKey }
    }
    if (activeFarm && !coldStartOverridden) {
      const farmLabel = activeFarm.name || activeFarm.farmId || 'warmup'
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode: 'cold_start_farm_lock',
        exitKey,
        message: `Profile is locked by active warmup farm "${farmLabel}"; pause the farm or explicitly override from the UI.`,
      })
      runtime.emitProgress({ record: res.record, task, status: 'failed', phase: 'preflight', detail: res.task?.message || '' })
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
      runtime.emitProgress({ record: res.record, task, status: 'failed', phase: 'preflight', detail: res.task?.message || '' })
      return { passed: false, record: res.record, account, profile, exitKey }
    }

    if (probeExternalWindow) {
      await runtime.probeExternalWindowReuse({ taskId: task.id, profile, headless: record.headless })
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
      await runtime.surfaceBrowserForHumanAuth(profile)
    }
    if (status === 'needs_human_auth' && typeof riskController?.recordVerificationRequired === 'function') {
      await riskController.recordVerificationRequired({
        accountId: account.id,
        platform: account.platform,
        exitKey,
        reason: sessionRes.reasonCode || 'needs_human_auth',
        verificationUrl: sessionRes.verificationUrl || sessionRes.studioUrl || adapter.studioUrl,
      }).catch((err) => {
        logger?.warn?.('omnimux-social: recordVerificationRequired preflight warning', { error: err?.message })
      })
    }
    const res = await recordsStore.updateTask(recordId, task.id, {
      status,
      reasonCode: sessionRes.reasonCode || null,
      exitKey,
      studioUrl: sessionRes.studioUrl || adapter.studioUrl,
      message: sessionRes.message || 'Preflight passed',
      ...(status === 'queued' && rawStatus === 'preflight' ? { historyDetail: 'publish_now_preflight_passed' } : {}),
    })
    if (status === 'failed' || status === 'needs_human_auth' || status === 'queued') {
      runtime.emitProgress({
        record: res.record,
        task: { ...task, status },
        status,
        phase: status === 'queued' ? 'queued' : 'preflight',
        detail: sessionRes.message || '',
      })
    }
    return { passed: rawStatus === 'preflight', status, record: res.record, account, profile, exitKey }
  }

  async function runPreflight({ recordId, taskId, caller = 'agent' } = {}) {
    const record = await recordsStore.getById(recordId)
    if (!record) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    const adapter = adapters.get(record.platform)
    const targets = selectTargetTasks(record, taskId)
    const ctxData = await runtime.loadRuntimeContext({
      platform: record.platform,
      accountIds: targets.map((t) => t.accountId),
    })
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
      if (task.status === 'published' || task.status === 'saved_to_platform_draft' || task.status === 'cancelled' || ACTIVE_PUBLISH_STATUSES.has(task.status)) {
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
    const targets = selectTargetTasks(record, taskId)
    const ctxData = await runtime.loadRuntimeContext({
      platform: record.platform,
      accountIds: targets.map((t) => t.accountId),
    })
    const explicitSingleTask = Boolean(taskId)

    let latestRecord = record
    for (const task of targets) {
      if (task.status === 'uncertain' || task.ambiguousAfterSubmit) {
        if (explicitSingleTask) {
          throw new SocialError('uncertain-locked', `Task "${task.id}" is uncertain and locked against automatic re-injection`)
        }
        continue
      }
      if (task.status === 'published' || task.status === 'saved_to_platform_draft' || task.status === 'cancelled' || ACTIVE_PUBLISH_STATUSES.has(task.status)) {
        if (explicitSingleTask) {
          throw new SocialError('conflict', `Task "${task.id}" is in state "${task.status}" and cannot be re-injected`)
        }
        continue
      }
      const account = ctxData.accountsById.get(task.accountId)
      if (!account) throw new SocialError('not-found', `Account "${task.accountId}" not found`)
      assertAccountAgentUsable(account, caller)
      if (caller === 'agent' && account.deviceId) {
        assertDevicesAgentUsable(ctxData.accounts, [account.deviceId], caller)
      }
      if (account.status === 'paused' || account.status === 'archived') {
        const pausedRes = await recordsStore.updateTask(recordId, task.id, {
          status: 'failed',
          reasonCode: account.status === 'archived' ? 'account_archived' : 'account_paused',
          message: `Account "${account.handle}" is ${account.status} and cannot run publish tasks.`,
        })
        latestRecord = pausedRes.record
        continue
      }
      if (isAccountLoginConfirmedInvalid(account)) {
        const authRes = await recordsStore.updateTask(recordId, task.id, {
          status: 'needs_human_auth',
          reasonCode: 'account_login_invalid',
          message: `Account "${account.handle}" login state is "${account.loginState}"; re-authenticate before publishing.`,
        })
        latestRecord = authRes.record
        continue
      }
      const { profile: resolvedProfile, device } = resolveProxyForAccount(account, ctxData)
      if (account.runtimeKind === 'device') {
        await recordsStore.updateTask(recordId, task.id, {
          status: 'inject',
          historyDetail: 'device_prepare_started',
          progress: { phase: 'inject', percent: null, detail: '', updatedAt: new Date().toISOString() },
        })
        runtime.emitProgress({ record, task, status: 'inject', phase: 'inject' })
        let devOutcome
        try {
          devOutcome = await prepareDevicePublish({
            account,
            device,
            record,
            mediaStore,
            deviceDriver,
            adapter,
            caller,
            logger,
          })
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          const code = err instanceof SocialError ? err.code : 'runtime-unavailable'
          devOutcome = { ok: false, status: 'failed', handoffMode: 'device_assisted', reasonCode: code, studioUrl: adapter.studioUrl, message: msg }
        }
        const devRes = await recordsStore.updateTask(recordId, task.id, {
          status: devOutcome.status || (devOutcome.ok ? 'awaiting_confirm' : 'failed'),
          handoffMode: 'device_assisted',
          reasonCode: devOutcome.reasonCode || null,
          studioUrl: devOutcome.studioUrl || adapter.studioUrl,
          progress: null,
          message: devOutcome.message || 'iOS 设备素材已导入，等待投屏确认发布',
        })
        runtime.emitProgress({
          record: devRes.record,
          task,
          status: devOutcome.ok ? 'completed' : (devOutcome.status || 'failed'),
          phase: devOutcome.ok ? 'awaiting_confirm' : (devOutcome.status || 'failed'),
          percent: devOutcome.ok ? 100 : null,
          detail: devOutcome.message || '',
        })
        latestRecord = devRes.record
        continue
      }
      const profile = resolvedProfile || (account.profileId ? { id: account.profileId } : null)
      if (!profile) throw new SocialError('invalid-input', `Account "${account.handle}" has no bound browser profile`)

      const coldStartOverridden = caller === 'ui' && record?.overrideColdStartLock === true
      if (ctxData.farmsLoadError && !coldStartOverridden) {
        const errMsg = `Unable to verify warmup farm cold-start lock (fail-closed): ${ctxData.farmsLoadError}`
        const res = await recordsStore.updateTask(recordId, task.id, {
          status: 'failed',
          reasonCode: 'cold_start_farm_lock',
          message: errMsg,
        })
        runtime.emitProgress({ record: res.record, task, status: 'failed', phase: 'inject', detail: errMsg })
        latestRecord = res.record
        continue
      }
      const activeFarm = ctxData.activeFarmByProfileId?.get(profile.id) || null
      if (activeFarm && !coldStartOverridden) {
        const farmLabel = activeFarm.name || activeFarm.farmId || 'warmup'
        const errMsg = `Profile is locked by active warmup farm "${farmLabel}"; pause the farm or explicitly override from the UI.`
        const res = await recordsStore.updateTask(recordId, task.id, {
          status: 'failed',
          reasonCode: 'cold_start_farm_lock',
          message: errMsg,
        })
        runtime.emitProgress({ record: res.record, task, status: 'failed', phase: 'inject', detail: errMsg })
        latestRecord = res.record
        continue
      }

      const controller = new AbortController()
      runtime.registerTaskController(task.id, controller)
      const uploadTimeoutMs = await runtime.resolveUploadTimeoutMs()
      const onProgress = runtime.createTaskProgressReporter(recordId, task.id, {
        label: buildTaskLabel(record, task),
        platform: record.platform,
        accountId: task.accountId,
      })
      await recordsStore.updateTask(recordId, task.id, { status: 'inject', historyDetail: 'inject_started', progress: { phase: 'inject', percent: null, detail: '', updatedAt: new Date().toISOString() } })
      runtime.emitProgress({ record, task, status: 'inject', phase: 'inject' })
      let outcome
      try {
        outcome = await runtime.withOptionalProfileLock(profile.id, async () => {
          await runtime.probeExternalWindowReuse({ taskId: task.id, profile, headless: record.headless })
          return adapter.injectDraft({
            driver,
            account,
            profile,
            record,
            task,
            signal: controller.signal,
            uploadTimeoutMs,
            onProgress,
          })
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const code = err instanceof SocialError ? err.code : 'runtime-unavailable'
        outcome = { ok: false, status: 'failed', reasonCode: code, studioUrl: adapter.studioUrl, message: msg }
      } finally {
        runtime.unregisterTaskController(task.id)
        runtime.consumeExternalWindow(task.id)
      }
      if ((runtime.isTaskCancelled(task.id) || controller.signal.aborted) && outcome?.status !== 'uncertain') {
        runtime.clearTaskCancellation(task.id)
        outcome = { ok: false, status: 'cancelled', reasonCode: 'cancelled_by_user', studioUrl: outcome?.studioUrl || adapter.studioUrl, message: 'Publish task cancelled by user.' }
      }
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: outcome.status || (outcome.ok ? 'awaiting_confirm' : 'failed'),
        reasonCode: outcome.reasonCode || null,
        studioUrl: outcome.studioUrl || adapter.studioUrl,
        progress: null,
        message: outcome.message || 'Draft prepared in Creator Studio; awaiting single-click confirmation.',
      })
      runtime.emitProgress({
        record: res.record,
        task,
        status: outcome.ok ? 'completed' : (outcome.status || 'failed'),
        phase: outcome.ok ? 'awaiting_confirm' : (outcome.status || 'failed'),
        percent: outcome.ok ? 100 : null,
        detail: outcome.message || '',
      })
      if (res.task?.status === 'needs_human_auth') {
        if (typeof riskController?.recordVerificationRequired === 'function') {
          await riskController.recordVerificationRequired({
            accountId: account.id,
            platform: account.platform,
            exitKey: res.task?.exitKey || null,
            reason: outcome.reasonCode || 'needs_human_auth',
            verificationUrl: outcome.verificationUrl || outcome.studioUrl || adapter.studioUrl,
          }).catch((err) => {
            logger?.warn?.('omnimux-social: recordVerificationRequired inject warning', { error: err?.message })
          })
        }
        await runtime.surfaceBrowserForHumanAuth(profile)
      }
      latestRecord = res.record
    }
    return latestRecord
  }

  return {
    executeTaskPreflight,
    runPreflight,
    injectDraft,
  }
}
