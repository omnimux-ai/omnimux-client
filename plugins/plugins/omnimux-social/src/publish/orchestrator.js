import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { PLATFORM_DRAFT_SUPPORTED, PLATFORM_MANAGE_URLS, PUBLISH_ACTIONS } from '../constants.js'
import { assertAccountAgentUsable, assertDevicesAgentUsable } from '../accounts/permission.js'
import { isOfficialAccountId } from '../official/service.js'
import { SocialError } from '../errors.js'
import { createAdapterRegistry } from './adapters/registry.js'
import { createCloudMediaStager } from './cloud-media-stage.js'
import { buildTaskSchedules } from './publish-scheduler.js'
import {
  ACTIVE_PUBLISH_STATUSES,
  createPublishRuntime,
  getSummaryFromRecords,
  isRetryableTask,
  resolveProxyForAccount,
} from './orchestrator-runtime.js'
import { createPreflightInjectStage } from './preflight-inject.js'
import { createSubmitExecutionStage } from './submit-execution.js'

export { isRetryableTask }

/**
 * 4-Stage browser-safe publish orchestrator (`draft -> preflight -> inject -> awaiting_confirm -> submitting -> published|needs_human_auth|failed|uncertain`).
 *
 * @param {{
 *   accountsStore: object,
 *   driver: object,
 *   mediaStore: object,
 *   recordsStore: object,
 *   riskController: object,
 *   sessionPool?: object | null,
 *   configStore?: object | null,
 *   adapters?: ReturnType<typeof createAdapterRegistry>,
 *   getAssetLibraryService?: () => object | null,
 *   cloudMediaStager?: { stageCloudMedia: (input: { cloudAssetId: string, kind?: string }) => Promise<object> },
 *   onPublishedAccount?: (info: { accountId: string, platform: string, recordId: string, taskId: string }) => unknown,
 *   logger?: object,
 * }} deps
 */
export function createPublishOrchestrator(deps) {
  const {
    accountsStore,
    officialService = null,
    driver,
    devicesStore = null,
    deviceDriver = null,
    mediaStore,
    recordsStore,
    riskController,
    sessionPool = null,
    configStore = null,
    progressHub = null,
    getAssetLibraryService,
    onPublishedAccount,
    notifier = null,
    getScheduler = null,
    getHubEvents = null,
    logger,
  } = deps
  const adapters = deps.adapters || createAdapterRegistry()
  const cloudMediaStager = deps.cloudMediaStager || createCloudMediaStager({
    mediaStore,
    getAssetLibraryService,
  })
  const runtime = createPublishRuntime({
    accountsStore,
    officialService,
    driver,
    devicesStore,
    deviceDriver,
    recordsStore,
    riskController,
    sessionPool,
    configStore,
    progressHub,
    onPublishedAccount,
    logger,
  })
  const preflightStage = createPreflightInjectStage({
    runtime,
    adapters,
    driver,
    deviceDriver,
    mediaStore,
    recordsStore,
    riskController,
    logger,
  })

  async function stageMedia(input = {}) {
    return mediaStore.stageMedia(input)
  }

  async function stageCloudMedia(input = {}) {
    return cloudMediaStager.stageCloudMedia(input)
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
    const publishAction = input.publishAction === undefined ? 'publish' : String(input.publishAction).trim().toLowerCase()
    if (!PUBLISH_ACTIONS.includes(publishAction)) {
      throw new SocialError('invalid-input', `Unsupported publishAction "${input.publishAction}". Allowed: ${PUBLISH_ACTIONS.join(', ')}`)
    }
    if (publishAction === 'platform_draft' && !PLATFORM_DRAFT_SUPPORTED.includes(platform)) {
      throw new SocialError('invalid-input', `Platform "${platform}" does not support saving directly to creator drafts`)
    }
    const ids = Array.isArray(input.accountIds) ? input.accountIds.map(String).filter(Boolean) : []
    if (ids.length === 0) {
      throw new SocialError('invalid-input', 'At least one accountId is required')
    }

    const ctxData = await runtime.loadRuntimeContext({ platform, accountIds: ids })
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
      if (caller === 'agent' && acc.deviceId) {
        assertDevicesAgentUsable(ctxData.accounts, [acc.deviceId], caller)
      }
      const { device, exitKey } = resolveProxyForAccount(acc, ctxData)
      return {
        ...acc,
        runtimeKind: acc.runtimeKind === 'device' ? 'device' : acc.runtimeKind === 'official_api' ? 'official_api' : 'browser',
        remoteAccountId: acc.remoteAccountId || null,
        deviceId: acc.deviceId || null,
        deviceName: device?.name || null,
        handoffMode: acc.runtimeKind === 'device' ? 'device_assisted' : null,
        exitKey,
        publishedUrl: null,
        studioUrl: acc.runtimeKind === 'official_api' ? null : adapter.studioUrl,
      }
    })

    const hasOfficial = selectedAccounts.some((acc) => acc.runtimeKind === 'official_api')
    const hasLocal = selectedAccounts.some((acc) => acc.runtimeKind !== 'official_api')
    if (hasOfficial && hasLocal) {
      throw new SocialError(
        'invalid-input',
        'Official API accounts cannot be mixed with local browser or device accounts in one publish request',
      )
    }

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
      ...(typeof input.description === 'string' ? { description: input.description } : {}),
      tags: input.tags,
      visibility: input.visibility,
      publishAction,
      headless: input.headless,
      autoClose: input.autoClose,
      mode: input.mode,
      media,
      coverMode: input.coverMode,
      cover,
      overrideColdStartLock: caller === 'ui' && input.overrideColdStartLock === true,
      ...(hasOfficial ? {
        tiktokOptions: input.tiktokOptions || null,
        isAigc: input.isAigc === true,
        photoCoverIndex: Number.isInteger(input.photoCoverIndex) ? input.photoCoverIndex : null,
        videoDurationSec: typeof input.videoDurationSec === 'number' ? input.videoDurationSec : null,
      } : {}),
      accounts: selectedAccounts,
    })
  }

  const submitStage = createSubmitExecutionStage({
    runtime,
    adapters,
    accountsStore,
    officialService,
    devicesStore,
    deviceDriver,
    mediaStore,
    driver,
    recordsStore,
    riskController,
    progressHub,
    createDraft,
    executeTaskPreflight: preflightStage.executeTaskPreflight,
    notifier,
    getScheduler,
    getHubEvents,
    logger,
  })

  function isOfficialTask(task) {
    return task?.runtimeKind === 'official_api'
      || isOfficialAccountId(task?.accountId)
      || Boolean(officialService?.isOfficialAccountId?.(task?.accountId))
  }

  function normalizeOfficialStatus(res, hasOfficialService) {
    if (!hasOfficialService) {
      return { available: false, signedIn: false, error: null }
    }
    return {
      available: res?.available !== false,
      signedIn: res?.signedIn !== false,
      error: res?.error || null,
    }
  }

  function assertTaskAccountAgentUsable({ task, account, officialStatus, caller }) {
    if (caller !== 'agent') return
    if (isOfficialTask(task)) {
      if (!officialStatus || officialStatus.available === false) {
        throw new SocialError('runtime-unavailable', 'Official API service is unavailable; cannot verify agent permission')
      }
      if (officialStatus.signedIn === false) {
        throw new SocialError('needs-omnimux', 'Sign in to OmniMux to verify agent permission for this official TikTok account')
      }
      if (officialStatus.error) {
        throw new SocialError('runtime-unavailable', `Failed to verify official TikTok account permission: ${officialStatus.error}`)
      }
      if (!account) {
        throw new SocialError('not-found', `Official account "${task.accountId}" not found; cannot verify agent permission`)
      }
    }
    if (account) assertAccountAgentUsable(account, caller)
  }

  async function loadCombinedAccounts(tasks = null) {
    const localList = await accountsStore.list()
    const hasOfficialService = Boolean(officialService && typeof officialService.listAccounts === 'function')
    const needsOfficial = !Array.isArray(tasks) || tasks.some(isOfficialTask)
    let officialList = []
    let officialStatus = normalizeOfficialStatus(null, hasOfficialService)
    if (hasOfficialService && needsOfficial) {
      try {
        const res = await officialService.listAccounts()
        officialList = Array.isArray(res?.accounts) ? res.accounts : []
        officialStatus = normalizeOfficialStatus(res, true)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        logger?.warn?.('omnimux-social: failed loading official accounts in orchestrator', {
          error: message,
        })
        officialStatus = {
          available: true,
          signedIn: true,
          error: message,
        }
      }
    }
    const list = [...localList, ...officialList]
    return { list, byId: new Map(list.map((a) => [a.id, a])), officialStatus }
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
    const ctxData = await runtime.loadRuntimeContext({ platform: record.platform, accountIds: [task.accountId] })
    const account = ctxData.accountsById.get(task.accountId)
    assertTaskAccountAgentUsable({ task, account, officialStatus: ctxData.officialStatus, caller })
    const devId = task.deviceId || account?.deviceId
    if (caller === 'agent' && devId) assertDevicesAgentUsable(ctxData.accounts, [devId], caller)

    if (task.runtimeKind === 'official_api' || account?.runtimeKind === 'official_api') {
      await recordsStore.updateTask(recordId, taskId, {
        status: 'draft',
        officialStage: null,
        reasonCode: null,
        message: 'Queued for official API retry',
      })
      return submitStage.publishNow({ recordId, taskId, confirm: true, async: true, caller })
    }

    await recordsStore.updateTask(recordId, taskId, {
      status: 'draft',
      reasonCode: null,
      message: 'Queued for clean preflight retry',
    })
    return preflightStage.runPreflight({ recordId, taskId, caller })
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
      let officialStatus = null
      if (isOfficialTask(task)) {
        const hasOfficialService = Boolean(officialService && typeof officialService.listAccounts === 'function')
        if (hasOfficialService) {
          try {
            const res = await officialService.listAccounts()
            officialStatus = normalizeOfficialStatus(res, true)
            account = (Array.isArray(res?.accounts) ? res.accounts : []).find((a) => a.id === task.accountId) || null
          } catch (err) {
            officialStatus = {
              available: true,
              signedIn: true,
              error: err instanceof Error ? err.message : String(err),
            }
          }
        } else {
          officialStatus = normalizeOfficialStatus(null, false)
        }
      } else {
        try {
          account = await accountsStore.getById(task.accountId)
        } catch (err) {
          if (!(err instanceof SocialError && err.code === 'not-found')) throw err
        }
      }
      assertTaskAccountAgentUsable({ task, account, officialStatus, caller })
    }

    const nextStatus = resolution === 'confirmed_published' ? 'published' : 'failed'
    if (resolution === 'confirmed_published' && !isOfficialTask(task)) {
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
    try {
      const bus = typeof getHubEvents === 'function' ? getHubEvents() : null
      bus?.emit?.({
        type: 'omnimux:funnel',
        payload: {
          event: 'funnel-social-resolution',
          platform: record.platform || 'other',
          publishAction: record.publishAction || 'publish',
          resolution,
          trigger: task?.scheduledAt ? 'schedule' : caller === 'ui' ? 'manual' : caller === 'agent' ? 'agent' : 'unknown',
        },
      })
    } catch (err) {
      logger?.debug?.('omnimux-social: funnel emit failed on resolveUncertain', {
        error: err instanceof Error ? err.message : String(err),
      })
    }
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
      const { byId: accountsById, officialStatus } = await loadCombinedAccounts(existing.tasks || [])
      for (const task of existing.tasks || []) {
        const account = accountsById.get(task.accountId)
        assertTaskAccountAgentUsable({ task, account, officialStatus, caller })
      }
    }
    const removed = await recordsStore.remove(recordId)
    return { ok: true, deleted: recordId, record: removed }
  }

  async function cancelTask({ recordId, taskId, accountId, caller = 'agent' } = {}) {
    const record = await recordsStore.getById(recordId)
    if (!record) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    let targets = Array.isArray(record.tasks) ? record.tasks : []
    if (taskId) {
      targets = targets.filter((t) => t.id === taskId)
    } else if (accountId) {
      targets = targets.filter((t) => t.accountId === accountId)
    }
    if (targets.length === 0) {
      throw new SocialError('not-found', `Publish task "${taskId || accountId || ''}" not found`)
    }
    const explicitSingle = Boolean(taskId || accountId)
    const { list: accountsList, byId: accountsById, officialStatus } = await loadCombinedAccounts(targets)
    let latestRecord = record
    for (const task of targets) {
      const acc = accountsById.get(task.accountId)
      const devId = acc?.deviceId || task.deviceId
      if (caller === 'agent') {
        assertTaskAccountAgentUsable({ task, account: acc, officialStatus, caller })
        if (devId) {
          assertDevicesAgentUsable(accountsList, [devId], caller)
          const lease = deviceDriver?.getLease?.(devId)
          if (lease && (!lease.accountId || lease.accountId === (acc?.id || task.accountId)) && lease.ownerCaller === 'ui') {
            throw new SocialError('device-busy', '设备发布租约由界面交互发起，AI 不可取消释放该租约')
          }
        }
      }
      let didCancel = false
      const res = await recordsStore.updateTask(recordId, task.id, (prev) => {
        if (prev.status === 'uncertain' || prev.ambiguousAfterSubmit) {
          if (explicitSingle) {
            throw new SocialError('uncertain-locked', `Task "${prev.id}" is uncertain and locked against cancellation`)
          }
          return {}
        }
        if (prev.status === 'published' || prev.status === 'saved_to_platform_draft') {
          if (explicitSingle) {
            throw new SocialError('conflict', `Task "${prev.id}" is already completed (${prev.status}) and cannot be cancelled`)
          }
          return {}
        }
        if (prev.status === 'cancelled') return {}
        didCancel = true
        runtime.markTaskCancelled(task.id, { duringSubmit: prev.status === 'submitting' })
        if (prev.status === 'submitting') {
          return {
            status: 'uncertain',
            ambiguousAfterSubmit: true,
            reasonCode: 'cancelled_during_submit',
            progress: null,
            message: 'Publish task cancelled during submit; inspect Creator Studio before retrying.',
            historyDetail: 'cancelled_during_submit',
          }
        }
        return {
          status: 'cancelled',
          reasonCode: 'cancelled_by_user',
          progress: null,
          message: 'Publish task cancelled by user.',
          historyDetail: 'cancelled_by_user',
        }
      })
      if (didCancel) {
        runtime.abortActiveTask(task.id)
        const leaseAccountId = acc?.id || task.accountId || null
        if ((acc?.runtimeKind === 'device' || task.runtimeKind === 'device') && devId && leaseAccountId) {
          deviceDriver?.releaseLease?.({ deviceId: devId, accountId: leaseAccountId, caller: 'ui' })
        }
        runtime.emitProgress({
          record: res.record,
          task,
          status: res.task?.status === 'uncertain' ? 'uncertain' : 'cancelled',
          phase: res.task?.status === 'uncertain' ? 'uncertain' : 'cancelled',
          detail: res.task?.message || '',
        })
      }
      latestRecord = res.record
    }
    return latestRecord
  }

  async function reconcileOrphanedTasks() {
    return recordsStore.reconcileOrphanedTasks()
  }

  async function getClearStats() {
    return recordsStore.getClearStats()
  }

  async function clearRecords({ scope } = {}) {
    return recordsStore.clearByScope(scope)
  }

  async function assertAccountsUsableForTasks(tasks = [], caller = 'agent') {
    if (caller !== 'agent') return
    const { list: accountsList, byId: accountsById, officialStatus } = await loadCombinedAccounts(tasks)
    for (const task of tasks) {
      const acc = accountsById.get(task.accountId)
      assertTaskAccountAgentUsable({ task, account: acc, officialStatus, caller })
      const devId = acc?.deviceId || task.deviceId
      if (devId) assertDevicesAgentUsable(accountsList, [devId], caller)
    }
  }

  async function schedulePublish({
    recordId,
    scheduledAt,
    staggerMinutes = 0,
    jitterMinutes = 0,
    missedGraceMinutes = 60,
    confirm,
    caller = 'agent',
    ...draftInput
  } = {}) {
    if (confirm !== true) {
      throw new SocialError('confirmation-required', 'Scheduling publish tasks requires explicit confirm: true')
    }
    const baseRecord = recordId
      ? await recordsStore.getById(recordId)
      : await createDraft(draftInput, { caller })
    if (!baseRecord) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    const eligible = (baseRecord.tasks || []).filter((t) => {
      if (t.status === 'uncertain' || t.ambiguousAfterSubmit) {
        throw new SocialError('uncertain-locked', `Task "${t.id}" is uncertain and locked against scheduling`)
      }
      return t.status === 'draft' || t.status === 'failed' || t.status === 'missed' || t.status === 'paused_schedule'
    })
    if (eligible.length === 0) {
      throw new SocialError('conflict', 'No schedulable tasks found on this publish record')
    }
    await assertAccountsUsableForTasks(eligible, caller)
    const plans = buildTaskSchedules({
      tasks: eligible,
      startAt: scheduledAt,
      staggerMinutes,
      jitterMinutes,
      missedGraceMinutes,
    })
    let latestRecord = baseRecord
    for (const plan of plans) {
      const res = await recordsStore.updateTask(baseRecord.id, plan.taskId, (prev) => {
        if (prev.status === 'uncertain' || prev.ambiguousAfterSubmit) {
          throw new SocialError('uncertain-locked', `Task "${prev.id}" is uncertain and locked against scheduling`)
        }
        if (prev.status !== 'draft' && prev.status !== 'failed' && prev.status !== 'missed' && prev.status !== 'paused_schedule') {
          throw new SocialError('conflict', `Task "${prev.id}" changed to "${prev.status}" and can no longer be scheduled`)
        }
        return {
          status: 'scheduled',
          scheduledAt: plan.scheduledAt,
          effectiveRunAt: plan.effectiveRunAt,
          staggerMinutes: plan.staggerMinutes,
          jitterMinutes: plan.jitterMinutes,
          missedGraceMinutes: plan.missedGraceMinutes,
          reasonCode: null,
          progress: null,
          message: `Scheduled for ${plan.effectiveRunAt}`,
          historyDetail: 'scheduled',
        }
      })
      latestRecord = res.record
    }
    const sched = typeof getScheduler === 'function' ? getScheduler() : null
    sched?.nudge?.()
    return latestRecord
  }

  async function rescheduleTask({
    recordId,
    taskId,
    scheduledAt,
    jitterMinutes,
    confirm,
    caller = 'agent',
  } = {}) {
    if (confirm !== true) {
      throw new SocialError('confirmation-required', 'Rescheduling a publish task requires explicit confirm: true')
    }
    const baseMs = typeof scheduledAt === 'number' ? scheduledAt : Date.parse(String(scheduledAt || ''))
    if (!Number.isFinite(baseMs)) {
      throw new SocialError('invalid-input', 'Invalid scheduledAt timestamp for reschedule')
    }
    if (baseMs < Date.now() - 60_000) {
      throw new SocialError('invalid-input', 'Cannot reschedule a task into the past')
    }
    const record = await recordsStore.getById(recordId)
    if (!record) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    const task = taskId
      ? (record.tasks || []).find((t) => t.id === taskId)
      : ((record.tasks || []).length === 1 ? record.tasks[0] : null)
    if (!task) {
      throw new SocialError(
        'not-found',
        taskId ? `Publish task "${taskId}" not found` : 'taskId is required for multi-task publish records',
      )
    }
    if (task.status === 'uncertain' || task.ambiguousAfterSubmit) {
      throw new SocialError('uncertain-locked', `Task "${task.id}" is uncertain and locked against rescheduling`)
    }
    if (task.status !== 'scheduled' && task.status !== 'paused_schedule') {
      throw new SocialError('conflict', `Task "${task.id}" in state "${task.status}" cannot be rescheduled`)
    }
    await assertAccountsUsableForTasks([task], caller)
    const [plan] = buildTaskSchedules({
      tasks: [task],
      startAt: baseMs,
      staggerMinutes: 0,
      jitterMinutes: jitterMinutes ?? task.jitterMinutes ?? 0,
      missedGraceMinutes: task.missedGraceMinutes ?? undefined,
    })
    const res = await recordsStore.updateTask(record.id, task.id, (prev) => {
      if (prev.status === 'uncertain' || prev.ambiguousAfterSubmit) {
        throw new SocialError('uncertain-locked', `Task "${prev.id}" is uncertain and locked against rescheduling`)
      }
      if (prev.status !== 'scheduled' && prev.status !== 'paused_schedule') {
        throw new SocialError('conflict', `Task "${prev.id}" changed to "${prev.status}" and can no longer be rescheduled`)
      }
      return {
        status: prev.status,
        scheduledAt: plan.scheduledAt,
        effectiveRunAt: plan.effectiveRunAt,
        jitterMinutes: plan.jitterMinutes,
        missedGraceMinutes: plan.missedGraceMinutes,
        reasonCode: prev.status === 'paused_schedule' ? prev.reasonCode : null,
        message: prev.status === 'paused_schedule'
          ? (prev.message || `Rescheduled (still paused) for ${plan.effectiveRunAt}`)
          : `Rescheduled for ${plan.effectiveRunAt}`,
        historyDetail: 'rescheduled',
      }
    })
    const sched = typeof getScheduler === 'function' ? getScheduler() : null
    sched?.nudge?.()
    return res.record
  }

  async function emergencyPause({ recordId, accountId, reason, confirm, caller = 'agent' } = {}) {
    const sched = typeof getScheduler === 'function' ? getScheduler() : null
    if (!sched) throw new SocialError('runtime-unavailable', 'Publish scheduler is not configured')
    return sched.emergencyPause({
      recordId,
      accountId,
      reason,
      confirm,
      caller,
      assertAllowedAccounts: (tasks) => assertAccountsUsableForTasks(tasks, caller),
    })
  }

  async function resumePaused({ recordId, accountId, rescheduleFrom, staggerMinutes, jitterMinutes, caller = 'agent' } = {}) {
    const sched = typeof getScheduler === 'function' ? getScheduler() : null
    if (!sched) throw new SocialError('runtime-unavailable', 'Publish scheduler is not configured')
    return sched.resumePaused({
      recordId,
      accountId,
      rescheduleFrom,
      staggerMinutes,
      jitterMinutes,
      caller,
      assertAllowedAccounts: (tasks) => assertAccountsUsableForTasks(tasks, caller),
    })
  }

  async function openPostManager({ recordId, taskId, caller = 'agent' } = {}) {
    const record = await recordsStore.getById(recordId)
    if (!record) throw new SocialError('not-found', `Publish record "${recordId}" not found`)
    const task = taskId
      ? (record.tasks || []).find((t) => t.id === taskId)
      : (record.tasks || [])[0]
    if (!task) throw new SocialError('not-found', `Publish task "${taskId || ''}" not found`)
    const acc = await accountsStore.getById(task.accountId)
    if (!acc) throw new SocialError('not-found', `Account "${task.accountId}" not found`)
    assertAccountAgentUsable(acc, caller)
    if (caller === 'agent' && acc.deviceId) {
      assertDevicesAgentUsable(await accountsStore.list(), [acc.deviceId], caller)
    }
    const platform = normalizePlatformId(task.platform || record.platform)
    const url = PLATFORM_MANAGE_URLS[platform]
    if (!url) {
      throw new SocialError('platform-unsupported', `No management URL registered for platform "${platform}"`)
    }
    const profileId = acc.profileId || task.profileId
    if (!profileId) {
      throw new SocialError('profile-missing', `Account "${acc.handle}" has no bound browser profile`)
    }
    if (typeof driver?.openUrl !== 'function') {
      throw new SocialError('runtime-unavailable', 'Browser driver openUrl is unavailable')
    }
    await driver.openUrl({ profileId, url })
    return { ok: true, url, profileId, platform }
  }

  async function openEvidencePreview(evidenceId) {
    return mediaStore.openEvidencePreview(evidenceId)
  }

  return {
    adapters,
    stageMedia,
    stageCloudMedia,
    stageMediaBytes,
    openMediaPreview,
    openEvidencePreview,
    listRecords,
    getRecord,
    createDraft,
    runPreflight: preflightStage.runPreflight,
    injectDraft: preflightStage.injectDraft,
    confirmPublish: submitStage.confirmPublish,
    publishNow: submitStage.publishNow,
    executeClaimedScheduledTask: submitStage.executeClaimedScheduledTask,
    schedulePublish,
    rescheduleTask,
    emergencyPause,
    resumePaused,
    openPostManager,
    retryTask,
    resolveUncertain,
    cancelTask,
    reconcileOrphanedTasks,
    getClearStats,
    clearRecords,
    deleteRecord,
    getSummaryFromRecords,
    dispose: runtime.dispose,
  }
}
