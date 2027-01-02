import { assertAccountAgentUsable, assertDevicesAgentUsable } from '../accounts/permission.js'
import { isOfficialAccountId } from '../official/service.js'
import { SocialError } from '../errors.js'
import { captureEvidenceBytes } from './adapters/common.js'
import { confirmDevicePublish, prepareDevicePublish } from './device-runner.js'
import {
  ACTIVE_PUBLISH_STATUSES,
  buildActiveFarmMap,
  buildTaskLabel,
  classifySubmitError,
  isAccountLoginConfirmedInvalid,
  resolveProxyForAccount,
  resolvePublishQueueKey,
  selectTargetTasks,
} from './orchestrator-runtime.js'

function isConfirmableTaskStatus(task) {
  if (!task || typeof task !== 'object') return false
  if (task.status === 'awaiting_confirm') return true
  return (
    task.status === 'needs_human_auth' &&
    task.handoffMode === 'device_assisted' &&
    task.reasonCode === 'device_media_import_manual'
  )
}

/**
 * Create the submission stage coordinator (`confirmPublish` + `publishNow`).
 */
export function createSubmitExecutionStage({
  runtime,
  adapters,
  accountsStore,
  officialService = null,
  devicesStore = null,
  deviceDriver = null,
  mediaStore = null,
  driver,
  recordsStore,
  riskController,
  progressHub = null,
  createDraft,
  executeTaskPreflight,
  notifier = null,
  getScheduler = null,
  getHubEvents = null,
  logger,
}) {
  const EVIDENCE_TERMINAL_STATUSES = new Set(['published', 'saved_to_platform_draft', 'failed', 'needs_human_auth', 'uncertain'])

  function resolveFunnelTrigger({ caller, task, isScheduled = false }) {
    if (isScheduled || task?.scheduledAt) return 'schedule'
    if (caller === 'ui') return 'manual'
    if (caller === 'agent') return 'agent'
    return 'unknown'
  }

  function emitPublishFunnel({ record, task, platform, status, reasonCode, trigger = 'unknown' }) {
    if (typeof getHubEvents !== 'function') return
    try {
      const bus = getHubEvents()
      if (!bus || typeof bus.emit !== 'function') return
      bus.emit({
        type: 'omnimux:funnel',
        payload: {
          event: 'funnel-social-publish',
          platform: platform || record?.platform || 'other',
          publishAction: record?.publishAction || 'publish',
          status,
          trigger,
          ...(reasonCode ? { reasonCode } : {}),
        },
      })
    } catch (err) {
      logger?.debug?.('omnimux-social: funnel emit failed', {
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  async function recordTerminalHooks({ record, recordId, task, accountId, platform, exitKey, status, reasonCode, message, verificationUrl, trigger = 'unknown' }) {
    if (status === 'needs_human_auth') {
      if (typeof riskController?.recordVerificationRequired === 'function') {
        await riskController.recordVerificationRequired({
          accountId,
          platform: platform || record?.platform || '',
          exitKey: exitKey || task?.exitKey || null,
          reason: reasonCode || 'needs_human_auth',
          verificationUrl: verificationUrl || task?.studioUrl || null,
        }).catch((err) => {
          logger?.warn?.('omnimux-social: recordVerificationRequired submit warning', {
            accountId,
            error: err instanceof Error ? err.message : String(err),
          })
        })
      }
      const sched = typeof getScheduler === 'function' ? getScheduler() : null
      if (sched && typeof sched.tripAccountScheduleBreaker === 'function') {
        try {
          await sched.tripAccountScheduleBreaker(accountId, reasonCode || 'needs_human_auth')
        } catch (err) {
          logger?.warn?.('omnimux-social: account schedule breaker failed', {
            accountId,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }
    }
    if (EVIDENCE_TERMINAL_STATUSES.has(status)) {
      emitPublishFunnel({ record, task, platform, status, reasonCode, trigger })
    }
    if (EVIDENCE_TERMINAL_STATUSES.has(status) && notifier && typeof notifier.notifyPublishOutcome === 'function') {
      void Promise.resolve(
        notifier.notifyPublishOutcome({
          record: record || { id: recordId },
          task,
          status,
          reason: message || reasonCode || '',
        }),
      ).catch((err) => {
        logger?.warn?.('omnimux-social: publish outcome notify failed', {
          recordId,
          taskId: task?.id,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }
  }

  async function captureAndPersistEvidence({ recordId, taskId, cdpSession, outcome }) {
    if (!mediaStore || typeof mediaStore.saveEvidenceImage !== 'function') return null
    try {
      const rawBytes = Buffer.isBuffer(outcome?.evidenceBytes)
        ? outcome.evidenceBytes
        : await captureEvidenceBytes(cdpSession)
      if (!rawBytes || rawBytes.length === 0) return null
      const saved = await mediaStore.saveEvidenceImage({ bytes: rawBytes, taskId })
      await recordsStore.updateTask(recordId, taskId, { evidenceImage: saved })
      return saved
    } catch (err) {
      logger?.warn?.('omnimux-social: evidence screenshot capture failed', {
        recordId,
        taskId,
        error: err instanceof Error ? err.message : String(err),
      })
      return null
    }
  }
  async function executeSingleConfirmTask({
    recordId,
    task,
    account,
    profile,
    device = null,
    exitKey,
    adapter,
    effectiveRecord,
    shouldAutoClose,
    caller = 'agent',
  }) {
    let outcome = null
    let submitAttempted = false
    const currentRec = await recordsStore.getById(recordId).catch(() => null)
    const freshTask = currentRec?.tasks?.find((t) => t.id === task.id) || task
    if (freshTask.status === 'uncertain' || freshTask.ambiguousAfterSubmit) {
      throw new SocialError('uncertain-locked', `Task "${task.id}" is uncertain and locked against submission`)
    }
    if (freshTask.status === 'published' || freshTask.status === 'saved_to_platform_draft' || freshTask.status === 'cancelled' || runtime.isTaskCancelled(task.id)) {
      runtime.clearTaskCancellation(task.id)
      return currentRec || null
    }
    let effectiveAccount = account
    try {
      effectiveAccount = await accountsStore.getById(task.accountId)
    } catch (err) {
      if (!(err instanceof SocialError && err.code === 'not-found')) throw err
      effectiveAccount = null
    }
    if (!effectiveAccount) {
      throw new SocialError('not-found', `Account "${task.accountId}" not found`)
    }
    if (caller === 'agent') {
      assertAccountAgentUsable(effectiveAccount, caller)
      if (effectiveAccount.deviceId) {
        assertDevicesAgentUsable(await accountsStore.list(), [effectiveAccount.deviceId], caller)
      }
    }
    if (effectiveAccount.status === 'paused' || effectiveAccount.status === 'archived') {
      const reasonCode = effectiveAccount.status === 'archived' ? 'account_archived' : 'account_paused'
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'failed',
        reasonCode,
        progress: null,
        message: `Account "${effectiveAccount.handle}" is ${effectiveAccount.status} and cannot run publish tasks.`,
      })
      runtime.emitProgress({ record: res.record, task, status: 'failed', phase: 'preflight', detail: res.task?.message || '' })
      await recordTerminalHooks({
        record: res.record,
        recordId,
        task,
        accountId: effectiveAccount.id,
        platform: effectiveRecord.platform,
        status: 'failed',
        reasonCode,
        message: res.task?.message || '',
        trigger: resolveFunnelTrigger({ caller, task }),
      })
      return res.record
    }
    if (isAccountLoginConfirmedInvalid(effectiveAccount)) {
      const res = await recordsStore.updateTask(recordId, task.id, {
        status: 'needs_human_auth',
        reasonCode: 'account_login_invalid',
        progress: null,
        message: `Account "${effectiveAccount.handle}" login state is "${effectiveAccount.loginState}"; re-authenticate before publishing.`,
      })
      runtime.emitProgress({ record: res.record, task, status: 'needs_human_auth', phase: 'preflight', detail: res.task?.message || '' })
      await recordTerminalHooks({
        record: res.record,
        recordId,
        task,
        accountId: effectiveAccount.id,
        platform: effectiveRecord.platform,
        status: 'needs_human_auth',
        reasonCode: 'account_login_invalid',
        message: res.task?.message || '',
        trigger: resolveFunnelTrigger({ caller, task }),
      })
      return res.record
    }

    if (effectiveAccount.runtimeKind === 'device') {
      const effectiveDevice = device || (effectiveAccount.deviceId && devicesStore
        ? await devicesStore.getById(effectiveAccount.deviceId).catch(() => null)
        : null)
      const controller = new AbortController()
      runtime.registerTaskController(task.id, controller)
      try {
        const slot = await riskController.acquireWriteSlot({ account: effectiveAccount, taskId: task.id, exitKey })
        try {
          let abortedBeforeSubmit = false
          const enterRes = await recordsStore.updateTask(recordId, task.id, (prev) => {
            if (prev.status === 'cancelled' || runtime.isTaskCancelled(task.id) || controller.signal.aborted) {
              abortedBeforeSubmit = true
              return { status: 'cancelled', reasonCode: prev.reasonCode || 'cancelled_by_user', progress: null, message: prev.message || 'Publish task cancelled by user.' }
            }
            return { status: 'submitting', historyDetail: 'device_publish_confirm', progress: null }
          })
          if (abortedBeforeSubmit) {
            return enterRes.record
          }
          outcome = await confirmDevicePublish({
            account: effectiveAccount,
            device: effectiveDevice,
            deviceDriver,
            adapter,
            publishedUrl: effectiveRecord.publishedUrl || task.publishedUrl || null,
          })
        } finally {
          slot.release()
        }
        const finalized = await runtime.finalizeTaskSubmitOutcome({
          recordId,
          task,
          account: effectiveAccount,
          exitKey,
          adapter,
          outcome,
        })
        runtime.notifyPublishedAccount({ status: finalized.nextStatus, account: effectiveAccount, recordId, taskId: task.id })
        await recordTerminalHooks({
          record: finalized.record,
          recordId,
          task,
          accountId: effectiveAccount.id,
          platform: effectiveAccount.platform,
          status: finalized.nextStatus,
          reasonCode: outcome?.reasonCode || '',
          message: outcome?.message || '',
          trigger: resolveFunnelTrigger({ caller, task }),
        })
        return finalized.record
      } finally {
        runtime.unregisterTaskController(task.id)
        runtime.clearTaskCancellation(task.id)
      }
    }
    const isPlatformDraft = effectiveRecord.publishAction === 'platform_draft'
    const coldStartOverridden = caller === 'ui' && effectiveRecord?.overrideColdStartLock === true
    if (typeof driver?.listFarms === 'function' && !coldStartOverridden) {
      let farmMap = null
      let farmErr = null
      try {
        const farmRes = await driver.listFarms()
        farmMap = buildActiveFarmMap(farmRes?.farms)
      } catch (err) {
        farmErr = err instanceof Error ? err.message : String(err)
      }
      const targetProfileId = profile?.id || effectiveAccount.profileId
      const activeFarm = farmMap && targetProfileId ? (farmMap.get(targetProfileId) || null) : null
      if (farmErr || activeFarm) {
        const message = farmErr
          ? `Unable to verify warmup farm cold-start lock (fail-closed): ${farmErr}`
          : `Profile is locked by active warmup farm "${activeFarm.name || activeFarm.farmId || 'warmup'}"; pause the farm or explicitly override from the UI.`
        const res = await recordsStore.updateTask(recordId, task.id, {
          status: 'failed',
          reasonCode: 'cold_start_farm_lock',
          progress: null,
          message,
        })
        runtime.emitProgress({ record: res.record, task, status: 'failed', phase: 'confirm', detail: message })
        await recordTerminalHooks({
          record: res.record,
          recordId,
          task,
          accountId: effectiveAccount.id,
          platform: effectiveRecord.platform,
          status: 'failed',
          reasonCode: 'cold_start_farm_lock',
          message,
          trigger: resolveFunnelTrigger({ caller, task }),
        })
        return res.record
      }
    }
    const controller = new AbortController()
    runtime.registerTaskController(task.id, controller)
    const uploadTimeoutMs = await runtime.resolveUploadTimeoutMs()
    const onProgress = runtime.createTaskProgressReporter(recordId, task.id, {
      label: buildTaskLabel(effectiveRecord, task),
      platform: effectiveRecord.platform,
      accountId: task.accountId,
    })
    let finalStatus = freshTask.status
    try {
      const slot = await riskController.acquireWriteSlot({ account: effectiveAccount, taskId: task.id, exitKey })
      try {
        if (runtime.isTaskCancelled(task.id) || controller.signal.aborted) {
          const canceledRes = await recordsStore.updateTask(recordId, task.id, {
            status: 'cancelled',
            reasonCode: 'cancelled_by_user',
            progress: null,
            message: 'Publish task cancelled by user.',
          })
          runtime.emitProgress({ record: canceledRes.record, task, status: 'cancelled', phase: 'cancelled', detail: 'Publish task cancelled by user.' })
          finalStatus = 'cancelled'
          return canceledRes.record
        }
        let abortedBeforeSubmit = false
        const enterSubmittingRes = await recordsStore.updateTask(recordId, task.id, (prev) => {
          if (prev.status === 'cancelled' || runtime.isTaskCancelled(task.id) || controller.signal.aborted) {
            abortedBeforeSubmit = true
            return {
              status: 'cancelled',
              reasonCode: prev.reasonCode || 'cancelled_by_user',
              progress: null,
              message: prev.message || 'Publish task cancelled by user.',
            }
          }
          return {
            status: 'submitting',
            historyDetail: isPlatformDraft ? 'single_click_save_draft' : 'single_click_submit',
            progress: { phase: 'uploading', percent: null, detail: '', updatedAt: new Date().toISOString() },
          }
        })
        if (abortedBeforeSubmit) {
          finalStatus = 'cancelled'
          return enterSubmittingRes.record
        }
        submitAttempted = true
        finalStatus = 'uncertain'
        try {
          outcome = await runtime.withOptionalProfileLock(profile?.id, async () => {
            await runtime.probeExternalWindowReuse({ taskId: task.id, profile, headless: effectiveRecord.headless })
            const args = {
              driver,
              account: effectiveAccount,
              profile,
              record: effectiveRecord,
              task,
              signal: controller.signal,
              uploadTimeoutMs,
              onProgress,
            }
            return isPlatformDraft ? adapter.savePlatformDraft(args) : adapter.submitDraft(args)
          })
        } catch (err) {
          outcome = classifySubmitError(err, adapter, {
            uncertainMessagePrefix: 'Publish state became uncertain after single-click submit',
            preserveSocialErrorCode: true,
          })
          const msg = err instanceof Error ? err.message : String(err)
          logger?.warn?.('omnimux-social: adapter submitDraft threw unexpectedly', {
            error: msg,
            clicked: outcome.ambiguousAfterSubmit,
          })
        }
      } finally {
        slot.release()
      }

      const isTerminalSuccessOrUncertain = (
        outcome?.status === 'published' ||
        outcome?.status === 'saved_to_platform_draft' ||
        outcome?.status === 'uncertain' ||
        outcome?.ambiguousAfterSubmit === true
      )
      if ((runtime.isTaskCancelled(task.id) || controller.signal.aborted) && !isTerminalSuccessOrUncertain) {
        outcome = await runtime.resolveCancelledSubmitOutcome({ recordId, taskId: task.id, outcome, adapter })
      }

      const finalized = await runtime.finalizeTaskSubmitOutcome({
        recordId,
        task,
        account: effectiveAccount,
        exitKey,
        adapter,
        outcome,
      })
      finalStatus = finalized.nextStatus
      if (finalStatus === 'needs_human_auth') {
        await runtime.surfaceBrowserForHumanAuth(profile)
      }
      await recordTerminalHooks({
        record: finalized.record,
        recordId,
        task,
        accountId: effectiveAccount.id,
        platform: effectiveAccount.platform,
        exitKey,
        status: finalStatus,
        reasonCode: outcome?.reasonCode || '',
        message: outcome?.message || '',
        verificationUrl: outcome?.verificationUrl || outcome?.studioUrl || adapter.studioUrl,
        trigger: resolveFunnelTrigger({ caller, task }),
      })
      return finalized.record
    } finally {
      runtime.unregisterTaskController(task.id)
      const reusedExternalWindow = runtime.consumeExternalWindow(task.id)
      runtime.clearTaskCancellation(task.id)
      if (submitAttempted) {
        if (
          shouldAutoClose &&
          !reusedExternalWindow &&
          finalStatus !== 'needs_human_auth' &&
          outcome?.reasonCode !== 'manual_studio_confirmation_required' &&
          profile?.id &&
          typeof driver?.stopProfile === 'function'
        ) {
          await driver.stopProfile({ id: profile.id }).catch((err) => {
            logger?.warn?.('omnimux-social: confirmPublish autoClose warning', { profileId: profile.id, error: err?.message })
          })
        }
        runtime.notifyPublishedAccount({ status: finalStatus, account: effectiveAccount, recordId, taskId: task.id })
      }
    }
  }

  async function confirmPublish({ recordId, taskId, confirm, autoClose, headless, publishedUrl, async = false, caller = 'agent' } = {}) {
    if (confirm !== true) {
      throw new SocialError('confirmation-required', 'Final single-click publish requires explicit confirm: true')
    }
    const record = await recordsStore.getById(recordId)
    if (!record) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    const effectiveRecord = {
      ...record,
      ...(headless !== undefined ? { headless: headless !== false } : {}),
      ...(publishedUrl !== undefined ? { publishedUrl } : {}),
    }
    const shouldAutoClose = (autoClose ?? record.autoClose) !== false
    const adapter = adapters.get(record.platform)
    const targets = selectTargetTasks(record, taskId)
    const ctxData = await runtime.loadRuntimeContext({
      platform: record.platform,
      accountIds: targets.map((t) => t.accountId),
    })

    const prepared = []
    for (const task of targets) {
      if (task.status === 'uncertain' || task.ambiguousAfterSubmit) {
        throw new SocialError('uncertain-locked', `Task "${task.id}" is uncertain and must be manually resolved before any action`)
      }
      if (task.status === 'published' || task.status === 'saved_to_platform_draft') continue
      if (!isConfirmableTaskStatus(task)) {
        throw new SocialError('conflict', `Task "${task.id}" is in "${task.status}" stage; inject draft before confirm_publish`)
      }
      const account = ctxData.accountsById.get(task.accountId)
      if (!account) throw new SocialError('not-found', `Account "${task.accountId}" not found`)
      assertAccountAgentUsable(account, caller)
      if (caller === 'agent' && account.deviceId) {
        assertDevicesAgentUsable(ctxData.accounts, [account.deviceId], caller)
      }
      const { profile: resolvedProfile, device, exitKey: resolvedExitKey } = resolveProxyForAccount(account, ctxData)
      const profile = resolvedProfile || (account.profileId ? { id: account.profileId } : null)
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
          if (!isConfirmableTaskStatus(prev)) {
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
        runtime.emitProgress({
          record: latestRecord,
          task: item.task,
          status: async === true ? 'queued' : 'submitting',
          phase: async === true ? 'queued' : 'uploading',
        })
      }
    } catch (claimErr) {
      await runtime.rollbackUnfinishedClaims(recordId, claimed, 'rollback_confirm_claim')
      throw claimErr
    }

    if (async === true) {
      for (const entry of claimed) {
        const item = entry.item
        runtime.enqueueAccountJob(resolvePublishQueueKey(item.account, item.task), () =>
          runtime.runQueuedTaskWithFailureGuard({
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
          caller,
        })
        entry.done = true
      }
      return latestRecord
    } catch (err) {
      await runtime.rollbackUnfinishedClaims(recordId, claimed, 'rollback_sync_confirm_failure')
      throw err
    }
  }

  async function executeSinglePublishNowTask({ baseRecord, task, effectiveRecord, adapter, ctxData, caller, isScheduled = false }) {
    const currentRec = await recordsStore.getById(baseRecord.id).catch(() => null)
    const freshTask = currentRec?.tasks?.find((t) => t.id === task.id) || task
    if (runtime.isTaskCancelled(task.id) || freshTask.status === 'cancelled') {
      runtime.clearTaskCancellation(task.id)
      return currentRec || baseRecord
    }

    const runtimeCtx = ctxData || (await runtime.loadRuntimeContext({
      platform: baseRecord.platform,
      accountIds: [task.accountId],
    }))
    const prelimAccount = runtimeCtx.accountsById.get(task.accountId)

    if (prelimAccount?.runtimeKind === 'official_api' || task.runtimeKind === 'official_api') {
      if (!officialService) {
        const failed = await recordsStore.updateTask(baseRecord.id, task.id, {
          status: 'failed',
          officialStage: 'failed',
          reasonCode: 'runtime-unavailable',
          message: 'Official TikTok integration service is unavailable.',
          progress: null,
        })
        return failed.record
      }
      if (!prelimAccount) {
        const failed = await recordsStore.updateTask(baseRecord.id, task.id, {
          status: 'failed',
          officialStage: 'failed',
          reasonCode: 'not-found',
          message: `Official account "${task.accountId}" not found.`,
          progress: null,
        })
        return failed.record
      }
      const controller = new AbortController()
      runtime.registerTaskController(task.id, controller)
      try {
        const res = await officialService.executePublish({
          record: effectiveRecord,
          task,
          account: prelimAccount,
          mediaStore,
          recordsStore,
          progressHub,
          signal: controller.signal,
          caller,
        })
        if (EVIDENCE_TERMINAL_STATUSES.has(res.nextStatus)) {
          await recordTerminalHooks({
            record: res.record,
            recordId: baseRecord.id,
            task,
            accountId: prelimAccount.id,
            platform: 'tiktok',
            status: res.nextStatus,
            reasonCode: res.reasonCode || '',
            message: res.message || '',
            trigger: resolveFunnelTrigger({ caller, task, isScheduled }),
          })
        }
        return res.record
      } finally {
        runtime.unregisterTaskController(task.id)
        runtime.clearTaskCancellation(task.id)
      }
    }

    const lockProfileId = prelimAccount?.profileId || task.profileId || null

    return runtime.withOptionalProfileLock(lockProfileId, async () => {
      if (runtime.isTaskCancelled(task.id)) {
        runtime.clearTaskCancellation(task.id)
        return (await recordsStore.getById(baseRecord.id).catch(() => null)) || baseRecord
      }

      let profile = null
      let cdpSession = null
      let lastStatus = task.status
      let handoffMode = null
      let reasonCode = null
      const controller = new AbortController()
      runtime.registerTaskController(task.id, controller)
      const uploadTimeoutMs = await runtime.resolveUploadTimeoutMs()
      const onProgress = runtime.createTaskProgressReporter(baseRecord.id, task.id, {
        label: buildTaskLabel(effectiveRecord, task),
        platform: effectiveRecord.platform,
        accountId: task.accountId,
      })
      const isPlatformDraft = effectiveRecord.publishAction === 'platform_draft'

      try {
        const pre = await executeTaskPreflight({
          recordId: baseRecord.id,
          record: effectiveRecord,
          task,
          adapter,
          ctxData: runtimeCtx,
          caller,
          surfaceOnAuth: false,
          passStatus: 'queued',
          probeExternalWindow: true,
        })
        let latestRecord = pre.record
        profile = pre.profile
        lastStatus = pre.status || 'failed'
        if (!pre.passed) {
          if (EVIDENCE_TERMINAL_STATUSES.has(lastStatus)) {
            await recordTerminalHooks({
              record: latestRecord,
              recordId: baseRecord.id,
              task,
              accountId: task.accountId,
              platform: baseRecord.platform,
              status: lastStatus,
              reasonCode: latestRecord?.tasks?.find((t) => t.id === task.id)?.reasonCode || '',
              message: latestRecord?.tasks?.find((t) => t.id === task.id)?.message || '',
              trigger: resolveFunnelTrigger({ caller, task, isScheduled }),
            })
          }
          return latestRecord
        }

        if (runtime.isTaskCancelled(task.id) || controller.signal.aborted) {
          const canceledRes = await recordsStore.updateTask(baseRecord.id, task.id, {
            status: 'cancelled',
            reasonCode: 'cancelled_by_user',
            progress: null,
            message: 'Publish task cancelled by user.',
          })
          runtime.emitProgress({ record: canceledRes.record, task, status: 'cancelled', phase: 'cancelled', detail: 'Publish task cancelled by user.' })
          lastStatus = 'cancelled'
          return canceledRes.record
        }

        if (pre.account?.runtimeKind === 'device') {
          await recordsStore.updateTask(baseRecord.id, task.id, {
            status: 'inject',
            historyDetail: 'publish_now_device_prepare',
            progress: { phase: 'inject', percent: null, detail: '', updatedAt: new Date().toISOString() },
          })
          runtime.emitProgress({ record: effectiveRecord, task, status: 'inject', phase: 'inject' })
          let devOutcome
          try {
            devOutcome = await prepareDevicePublish({
              account: pre.account,
              device: pre.device || null,
              record: effectiveRecord,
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
          handoffMode = 'device_assisted'
          reasonCode = devOutcome.reasonCode || null
          const devStatus = devOutcome.status || (devOutcome.ok ? 'awaiting_confirm' : 'failed')
          const injectedDeviceStep = await recordsStore.updateTask(baseRecord.id, task.id, {
            status: devStatus,
            handoffMode: 'device_assisted',
            reasonCode,
            studioUrl: devOutcome.studioUrl || adapter.studioUrl,
            progress: null,
            message: devOutcome.message || 'iOS 设备已准备就绪，请在投屏窗确认发布',
          })
          lastStatus = devStatus
          latestRecord = injectedDeviceStep.record
          runtime.emitProgress({
            record: latestRecord,
            task,
            status: devOutcome.ok ? 'completed' : devStatus,
            phase: devOutcome.ok ? 'awaiting_confirm' : devStatus,
            percent: devOutcome.ok ? 100 : null,
            detail: devOutcome.message || '',
          })
          if (!devOutcome.ok && EVIDENCE_TERMINAL_STATUSES.has(devStatus)) {
            await recordTerminalHooks({
              record: latestRecord,
              recordId: baseRecord.id,
              task,
              accountId: task.accountId,
              platform: baseRecord.platform,
              status: devStatus,
              reasonCode: reasonCode || '',
              message: devOutcome.message || '',
              trigger: resolveFunnelTrigger({ caller, task, isScheduled }),
            })
          }
          return latestRecord
        }

        if (typeof driver?.openCdpPage === 'function' && profile?.id) {
          cdpSession = await driver.openCdpPage({
            profileId: profile.id,
            background: effectiveRecord.headless !== false,
            urlHint: adapter.urlHint || adapter.platform,
          }).catch((err) => {
            logger?.warn?.('omnimux-social: publishNow openCdpPage unavailable', { error: err?.message })
            return null
          })
        }

        await recordsStore.updateTask(baseRecord.id, task.id, {
          status: 'inject',
          historyDetail: 'publish_now_inject',
          progress: { phase: 'inject', percent: null, detail: '', updatedAt: new Date().toISOString() },
        })
        runtime.emitProgress({ record: effectiveRecord, task, status: 'inject', phase: 'inject' })
        let injectOutcome
        try {
          injectOutcome = await adapter.injectDraft({
            driver,
            account: pre.account,
            profile,
            record: effectiveRecord,
            task,
            cdpSession,
            signal: controller.signal,
            uploadTimeoutMs,
            onProgress,
          })
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          injectOutcome = { ok: false, status: 'failed', reasonCode: 'inject-failed', studioUrl: adapter.studioUrl, message: msg }
        }
        if ((runtime.isTaskCancelled(task.id) || controller.signal.aborted) && injectOutcome?.status !== 'uncertain') {
          injectOutcome = { ok: false, status: 'cancelled', reasonCode: 'cancelled_by_user', studioUrl: injectOutcome?.studioUrl || adapter.studioUrl, message: 'Publish task cancelled by user.' }
        }
        handoffMode = injectOutcome?.handoffMode || null
        const injectNextStatus = injectOutcome.status || (injectOutcome.ok ? 'awaiting_confirm' : 'failed')
        const injectedStep = await recordsStore.updateTask(baseRecord.id, task.id, {
          status: injectNextStatus,
          reasonCode: injectOutcome.reasonCode || null,
          studioUrl: injectOutcome.studioUrl || adapter.studioUrl,
          progress: injectNextStatus === 'awaiting_confirm' ? undefined : null,
          message: injectOutcome.message || 'Draft prepared in Creator Studio.',
        })
        latestRecord = injectedStep.record
        lastStatus = injectNextStatus
        reasonCode = injectOutcome.reasonCode || null
        if (injectNextStatus !== 'awaiting_confirm') {
          runtime.emitProgress({
            record: latestRecord,
            task,
            status: injectNextStatus,
            phase: injectNextStatus,
            percent: injectNextStatus === 'published' || injectNextStatus === 'saved_to_platform_draft' ? 100 : null,
            detail: injectOutcome.message || '',
          })
          if (EVIDENCE_TERMINAL_STATUSES.has(injectNextStatus)) {
            if (Buffer.isBuffer(injectOutcome?.evidenceBytes) || cdpSession) {
              await captureAndPersistEvidence({
                recordId: baseRecord.id,
                taskId: task.id,
                cdpSession,
                outcome: injectOutcome,
              })
            }
            await recordTerminalHooks({
              record: latestRecord,
              recordId: baseRecord.id,
              task,
              accountId: task.accountId,
              platform: baseRecord.platform,
              exitKey: pre.exitKey,
              status: injectNextStatus,
              reasonCode: injectOutcome?.reasonCode || '',
              message: injectOutcome?.message || '',
              verificationUrl: injectOutcome?.verificationUrl || injectOutcome?.studioUrl || adapter.studioUrl,
              trigger: resolveFunnelTrigger({ caller, task, isScheduled }),
            })
          }
          return latestRecord
        }
        if (injectOutcome?.injected === false || handoffMode === 'browser_assisted') {
          runtime.emitProgress({
            record: latestRecord,
            task,
            status: 'completed',
            phase: 'awaiting_confirm',
            percent: 100,
            detail: injectOutcome.message || '',
          })
          return latestRecord
        }

        if (runtime.isTaskCancelled(task.id) || controller.signal.aborted) {
          const canceledRes = await recordsStore.updateTask(baseRecord.id, task.id, {
            status: 'cancelled',
            reasonCode: 'cancelled_by_user',
            progress: null,
            message: 'Publish task cancelled by user.',
          })
          runtime.emitProgress({ record: canceledRes.record, task, status: 'cancelled', phase: 'cancelled', detail: 'Publish task cancelled by user.' })
          lastStatus = 'cancelled'
          return canceledRes.record
        }

        const exitKey = pre.exitKey !== 'direct:local' ? pre.exitKey : (task.exitKey || pre.exitKey)
        const slot = await riskController.acquireWriteSlot({ account: pre.account, taskId: task.id, exitKey })
        let submitOutcome
        let abortedBeforeSubmit = false
        try {
          if (runtime.isTaskCancelled(task.id) || controller.signal.aborted) {
            abortedBeforeSubmit = true
          } else {
            await recordsStore.updateTask(baseRecord.id, task.id, (prev) => {
              if (prev.status === 'cancelled' || runtime.isTaskCancelled(task.id) || controller.signal.aborted) {
                abortedBeforeSubmit = true
                return {
                  status: 'cancelled',
                  reasonCode: prev.reasonCode || 'cancelled_by_user',
                  progress: null,
                  message: prev.message || 'Publish task cancelled by user.',
                }
              }
              return {
                status: 'submitting',
                historyDetail: isPlatformDraft ? 'publish_now_save_draft' : 'publish_now_submit',
                progress: { phase: 'uploading', percent: null, detail: '', updatedAt: new Date().toISOString() },
              }
            })
          }
          if (abortedBeforeSubmit) {
            submitOutcome = {
              ok: false,
              status: 'cancelled',
              reasonCode: 'cancelled_by_user',
              studioUrl: adapter.studioUrl,
              ambiguousAfterSubmit: false,
              message: 'Publish task cancelled by user.',
            }
          } else {
            try {
              const actionArgs = {
                driver,
                account: pre.account,
                profile,
                record: effectiveRecord,
                task,
                cdpSession,
                signal: controller.signal,
                uploadTimeoutMs,
                onProgress,
              }
              submitOutcome = isPlatformDraft
                ? await adapter.savePlatformDraft(actionArgs)
                : await adapter.submitDraft(actionArgs)
            } catch (err) {
              submitOutcome = classifySubmitError(err, adapter, {
                uncertainMessagePrefix: 'Publish state became uncertain after click',
                preserveSocialErrorCode: false,
              })
            }
          }
        } finally {
          slot.release()
        }

        const isTerminalSuccessOrUncertain = (
          submitOutcome?.status === 'published' ||
          submitOutcome?.status === 'saved_to_platform_draft' ||
          submitOutcome?.status === 'uncertain' ||
          submitOutcome?.ambiguousAfterSubmit === true
        )
        if ((runtime.isTaskCancelled(task.id) || controller.signal.aborted) && !isTerminalSuccessOrUncertain) {
          submitOutcome = await runtime.resolveCancelledSubmitOutcome({ recordId: baseRecord.id, taskId: task.id, outcome: submitOutcome, adapter })
        }

        reasonCode = submitOutcome.reasonCode || null
        const finalized = await runtime.finalizeTaskSubmitOutcome({
          recordId: baseRecord.id,
          task,
          account: pre.account,
          exitKey,
          adapter,
          outcome: submitOutcome,
        })
        latestRecord = finalized.record
        lastStatus = finalized.nextStatus
        if (EVIDENCE_TERMINAL_STATUSES.has(lastStatus) && (Buffer.isBuffer(submitOutcome?.evidenceBytes) || cdpSession)) {
          await captureAndPersistEvidence({
            recordId: baseRecord.id,
            taskId: task.id,
            cdpSession,
            outcome: submitOutcome,
          })
        }
        await recordTerminalHooks({
          record: latestRecord,
          recordId: baseRecord.id,
          task,
          accountId: task.accountId,
          platform: baseRecord.platform,
          exitKey,
          status: lastStatus,
          reasonCode: submitOutcome?.reasonCode || '',
          message: submitOutcome?.message || '',
          verificationUrl: submitOutcome?.verificationUrl || submitOutcome?.studioUrl || adapter.studioUrl,
          trigger: resolveFunnelTrigger({ caller, task, isScheduled }),
        })
        return latestRecord
      } finally {
        runtime.unregisterTaskController(task.id)
        const reusedExternalWindow = runtime.consumeExternalWindow(task.id)
        runtime.clearTaskCancellation(task.id)
        if (lastStatus === 'needs_human_auth') {
          await runtime.surfaceBrowserForHumanAuth(profile, cdpSession)
        }
        await cdpSession?.dispose?.().catch(() => {})
        if (
          effectiveRecord.autoClose !== false &&
          !reusedExternalWindow &&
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
        runtime.notifyPublishedAccount({ status: lastStatus, account: { id: task.accountId, platform: baseRecord.platform }, recordId: baseRecord.id, taskId: task.id })
      }
    })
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
      if (task.status === 'published' || task.status === 'saved_to_platform_draft') continue
      if (ACTIVE_PUBLISH_STATUSES.has(task.status) || task.status === 'cancelled') {
        throw new SocialError('conflict', `Task "${task.id}" is in "${task.status}" stage and cannot publishNow`)
      }
      eligibleTargets.push(task)
    }

    if (eligibleTargets.length === 0) return baseRecord

    const localAccounts = await accountsStore.list()
    const needsOfficial = eligibleTargets.some(
      (task) => task?.runtimeKind === 'official_api'
        || isOfficialAccountId(task?.accountId)
        || Boolean(officialService?.isOfficialAccountId?.(task?.accountId)),
    )
    const officialRes = needsOfficial && officialService && typeof officialService.listAccounts === 'function'
      ? await officialService.listAccounts().catch((err) => {
          logger?.warn?.('omnimux-social: failed loading official accounts in publishNow', {
            error: err instanceof Error ? err.message : String(err),
          })
          return { accounts: [] }
        })
      : { accounts: [] }
    const accountsList = [...localAccounts, ...(Array.isArray(officialRes?.accounts) ? officialRes.accounts : [])]
    const accountsById = new Map(accountsList.map((a) => [a.id, a]))
    for (const task of eligibleTargets) {
      const account = accountsById.get(task.accountId)
      if (!account) {
        throw new SocialError('not-found', `Account "${task.accountId}" not found`)
      }
      if (account.runtimeKind !== 'official_api' || caller === 'agent') {
        assertAccountAgentUsable(account, caller)
      }
      if (caller === 'agent' && account.deviceId) {
        assertDevicesAgentUsable(accountsList, [account.deviceId], caller)
      }
    }

    const claimed = []
    let latestRecord = baseRecord
    try {
      for (const task of eligibleTargets) {
        const claimedRes = await recordsStore.updateTask(baseRecord.id, task.id, (prev) => {
          if (prev.status === 'uncertain' || prev.ambiguousAfterSubmit) {
            throw new SocialError('uncertain-locked', `Task "${prev.id}" is uncertain and locked against automatic publishing`)
          }
          if (prev.status === 'published' || prev.status === 'saved_to_platform_draft' || ACTIVE_PUBLISH_STATUSES.has(prev.status) || prev.status === 'cancelled') {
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
      await runtime.rollbackUnfinishedClaims(baseRecord.id, claimed, 'rollback_publish_claim')
      throw claimErr
    }

    if (async === true) {
      for (const entry of claimed) {
        const queueAccount = accountsById.get(entry.task.accountId)
        runtime.enqueueAccountJob(resolvePublishQueueKey(queueAccount, entry.task), () =>
          runtime.runQueuedTaskWithFailureGuard({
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
          ctxData: null,
          caller,
        })
        entry.done = true
      }
      return latestRecord
    } catch (err) {
      await runtime.rollbackUnfinishedClaims(baseRecord.id, claimed, 'rollback_sync_publish_failure')
      throw err
    }
  }

  async function executeClaimedScheduledTask({ recordId, taskId, caller = 'ui' } = {}) {
    const baseRecord = await recordsStore.getById(recordId)
    if (!baseRecord) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    const task = (baseRecord.tasks || []).find((t) => t.id === taskId)
    if (!task) throw new SocialError('not-found', `Publish task "${taskId}" not found`)
    if (task.status !== 'queued') {
      throw new SocialError('conflict', `Scheduled task "${taskId}" must be claimed in queued state before execution (got "${task.status}")`)
    }
    const adapter = adapters.get(baseRecord.platform)
    const queueAccount = await accountsStore.getById(task.accountId).catch(() => null)
    return runtime.enqueueAccountJob(resolvePublishQueueKey(queueAccount, task), () =>
      runtime.runQueuedTaskWithFailureGuard({
        recordId: baseRecord.id,
        taskId: task.id,
        studioUrl: adapter.studioUrl,
        fallbackCode: 'schedule-exec-failed',
        runner: () =>
          executeSinglePublishNowTask({
            baseRecord,
            task,
            effectiveRecord: baseRecord,
            adapter,
            ctxData: null,
            caller,
            isScheduled: true,
          }),
      }),
    )
  }

  return {
    confirmPublish,
    publishNow,
    executeClaimedScheduledTask,
  }
}
