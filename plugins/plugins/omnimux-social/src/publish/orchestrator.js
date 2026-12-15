import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { PLATFORM_DRAFT_SUPPORTED, PUBLISH_ACTIONS } from '../constants.js'
import { assertAccountAgentUsable, assertDevicesAgentUsable } from '../accounts/permission.js'
import { SocialError } from '../errors.js'
import { createAdapterRegistry } from './adapters/registry.js'
import { createCloudMediaStager } from './cloud-media-stage.js'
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
    logger,
  } = deps
  const adapters = deps.adapters || createAdapterRegistry()
  const cloudMediaStager = deps.cloudMediaStager || createCloudMediaStager({
    mediaStore,
    getAssetLibraryService,
  })
  const runtime = createPublishRuntime({
    accountsStore,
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

    const ctxData = await runtime.loadRuntimeContext()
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
        runtimeKind: acc.runtimeKind === 'device' ? 'device' : 'browser',
        deviceId: acc.deviceId || null,
        deviceName: device?.name || null,
        handoffMode: acc.runtimeKind === 'device' ? 'device_assisted' : null,
        exitKey,
        publishedUrl: null,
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
      publishAction,
      headless: input.headless,
      autoClose: input.autoClose,
      mode: input.mode,
      media,
      coverMode: input.coverMode,
      cover,
      accounts: selectedAccounts,
    })
  }

  const submitStage = createSubmitExecutionStage({
    runtime,
    adapters,
    accountsStore,
    devicesStore,
    deviceDriver,
    mediaStore,
    driver,
    recordsStore,
    riskController,
    createDraft,
    executeTaskPreflight: preflightStage.executeTaskPreflight,
    logger,
  })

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
    const ctxData = await runtime.loadRuntimeContext()
    const account = ctxData.accountsById.get(task.accountId)
    if (account) assertAccountAgentUsable(account, caller)
    const devId = task.deviceId || account?.deviceId
    if (caller === 'agent' && devId) assertDevicesAgentUsable(ctxData.accounts, [devId], caller)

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
    const accountsList = await accountsStore.list()
    const accountsById = new Map(accountsList.map((a) => [a.id, a]))
    let latestRecord = record
    for (const task of targets) {
      const acc = accountsById.get(task.accountId)
      const devId = acc?.deviceId || task.deviceId
      if (caller === 'agent') {
        if (acc) assertAccountAgentUsable(acc, caller)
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

  return {
    adapters,
    stageMedia,
    stageCloudMedia,
    stageMediaBytes,
    openMediaPreview,
    listRecords,
    getRecord,
    createDraft,
    runPreflight: preflightStage.runPreflight,
    injectDraft: preflightStage.injectDraft,
    confirmPublish: submitStage.confirmPublish,
    publishNow: submitStage.publishNow,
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
