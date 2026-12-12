import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { OmnimuxError, unwrapAdapterError } from './errors.js'
import {
  attachGenerationErrorDetail,
  buildHubGenerationErrorDetail,
  parseUpstreamStructuredError,
} from './generation-error-detail.js'
import { hasChannelEvidence, hasGroupFailoverEvidence } from '../errors/channel-classifier.js'
import { classifyQuotaFailure } from '../errors/quota-classifier.js'
import { downloadMediaFile } from './job.js'
import { createOpenAiMediaRuntime, pollOpenAiMediaTask, withRoutingGroup } from './protocols/openai-media.js'
import { parseMediaConfig, resolveMediaAuth, resolveMediaRoute } from './route.js'
import { mapOmnimuxInput, pickMediaUrl, taskPathFor } from './vendors/omnimux.js'
import { H3_AUTODL_MODEL } from './vendors/autodl-h3.js'
import {
  assertGuardOutput,
  assertGuardSubmit,
} from '../catalog/contract/submit-guard/index.js'
import { probeMediaAssets } from './asset-probe.js'
import { prepareReferencePayload } from '../reference-storage/prepare.js'
import { generateComfyUiVideo, isComfyUiVideoRoute } from './comfyui-instance.js'
import { MEDIA_EXECUTION_BUDGET_MS } from './task-deadline.js'
import { generateSpeech } from './speech.js'
import { generateCliSpeech } from './cli-speech.js'
import {
  getMediaTaskRecord,
  findMediaTaskByUpstreamId,
  findMediaTaskByRequestKey,
  createMediaTaskRecord,
  saveMediaTaskRecord,
  updateMediaTaskRecord,
  acquireMediaTaskLock,
  recordMediaCollectionFailure,
} from './task-store.js'
import { hostLocalAssetsIfNeeded, isLocalMediaSource, isRemoteGateway } from './gateway-upload.js'
import { appendMediaTaskLog } from './task-log.js'
import { resolveScenarioChoice, assertScenarioRequestIntent } from '../settings/runtime-mode.js'
import { resolveExecutionPlan } from './execution-plan.js'
import { parseModelAndGroup, getModelChannelGroups } from '../catalog/serving/channel-groups.js'
import { getRuntimeContractIndex } from '../catalog/runtime-index.js'
import { resolveCurrentSnapshot } from '../catalog/cloud/current.js'
import { findSnapshotModel, snapshotGroupRatio } from '../catalog/cloud/view.js'
export { probeMediaAssets } from './asset-probe.js'
export { hostLocalAssetsIfNeeded, uploadMediaToGateway, isLocalMediaSource } from './gateway-upload.js'

export const EXTERNAL_MEDIA_PROVIDERS = Object.freeze(['byok', 'fal', 'openai', 'openrouter', 'siliconflow', 'custom'])

/**
 * 判定指定的媒体提供商是否属于外部/BYOK 提供商（豁免官方 SubmitGuard 目录契约）
 * @param {unknown} providerId
 * @returns {boolean}
 */
export function isExternalMediaProvider(providerId) {
  return typeof providerId === 'string' && EXTERNAL_MEDIA_PROVIDERS.includes(providerId.toLowerCase().trim())
}

const CAPABILITY_SEAM = Object.freeze({
  video: 'videoGenerate',
  image: 'imageGenerate',
  audio: 'audioGenerate',
})

/**
 * @param {string} capability
 * @param {{
 *   prompt?: string,
 *   deferVisualPrompt?: boolean,
 *   dest: string,
 *   duration?: number,
 *   image?: string,
 *   speech?: string,
 *   audio?: string,
 *   references?: Array<{ role?: string, type: string, pathOrUrl: string, [key: string]: unknown }>,
 *   audioTrack?: { role?: string, type: string, pathOrUrl: string, [key: string]: unknown },
 *   voice?: string,
 *   style?: string,
 *   instrumental?: boolean,
 *   speed?: number,
 *   format?: string,
 *   aspectRatio?: string,
 *   resolution?: string,
 *   sound?: boolean,
 *   seed?: number,
 *   watermark?: boolean,
 *   outputFormat?: string,
 *   referenceTaskType?: string,
 *   generationType?: string,
 *   returnLastFrame?: boolean,
 *   webSearch?: boolean,
 *   nsfwCheck?: boolean,
 *   fileUrl?: string,
 *   linkUrl?: string,
 *   provider?: string,
 *   model?: string,
 *   operation?: string,
 *   image_tail?: string,
 *   imageTail?: string,
 *   taskId?: string,
 *   submittedAt?: number,
 *   deadlineMs?: number,
 *   pollIntervalMs?: number,
 *   requestTimeoutMs?: number,
 *   sleep?: (ms: number) => Promise<void>,
 *   wait?: boolean,
 *   signal?: AbortSignal,
 *   env?: Record<string, string | undefined>,
 *   media?: unknown,
 *   fetcher?: typeof fetch,
 *   store?: { resolve: () => Promise<string | undefined> },
 *   credentials?: { resolve: (ref: string) => Promise<{ value?: string } | undefined> },
 *   runtime?: { execute: (req: object) => Promise<{ taskId?: string, outputs: Array<{ type: string, url?: string }> }> },
 * }} input
 */
const KNOWN_CAPABILITIES = Object.freeze(['image', 'video', 'audio'])

export async function executeOmnimuxMedia(capability, input) {
  if (!KNOWN_CAPABILITIES.includes(capability)) {
    throw new OmnimuxError('omnimux-invalid-request', `不支持的媒体能力类型: ${capability}，仅支持 image/video/audio`)
  }
  if (!input || typeof input !== 'object') {
    throw new OmnimuxError('omnimux-invalid-request', 'input must be an object')
  }
  if (!input.dest) {
    throw new OmnimuxError('omnimux-invalid-request', 'dest is required')
  }
  const taskRef = typeof input.taskRef === 'string' ? input.taskRef.trim() : ''
  const taskId = typeof input.taskId === 'string' ? input.taskId.trim() : ''
  const isCollectRequest = Boolean(taskRef || taskId)
  const taskRecord = taskRef
    ? getMediaTaskRecord(taskRef)
    : (taskId ? findMediaTaskByUpstreamId(taskId) : null)

  let media = parseMediaConfig(input.media)
  const plannedCatalog = resolveCurrentSnapshot()
  const runtimeContractIndex = getRuntimeContractIndex({
    ...(input.catalogIndex ? { localIndex: input.catalogIndex } : {}),
    snapshot: plannedCatalog.snapshot,
  })
  /** @type {ReturnType<typeof resolveMediaRoute> | undefined} */
  let activeRoute
  /**
   * Enrich an error with hub catalog metadata and any upstream structured details.
   * Best-effort: never replaces the original error if catalog inspection throws.
   *
   * @template T
   * @param {T} err
   * @param {{ code?: string, modelId?: string, group?: string, operation?: string, snapshot?: unknown, rawError?: unknown, recomputeFromCatalog?: boolean }} [overrides]
   * @returns {T}
   */
  const enrichFailure = (err, overrides = {}) => {
    try {
      const targetSnapshot = overrides.snapshot ?? runtimeContractIndex.snapshot
      const parsedModel = parseModelAndGroup(input.model)
      const extractedDetails = parseUpstreamStructuredError(err?.details)
        ?? parseUpstreamStructuredError(overrides.rawError)
        ?? parseUpstreamStructuredError(err)
      const upstreamDetails = overrides.recomputeFromCatalog ? undefined : extractedDetails
      const targetModelId = overrides.modelId ?? activeRoute?.modelId ?? extractedDetails?.model ?? parsedModel.modelId
      const targetIndex = targetSnapshot === runtimeContractIndex.snapshot
        ? runtimeContractIndex
        : getRuntimeContractIndex({
          ...(input.catalogIndex ? { localIndex: input.catalogIndex } : {}),
          snapshot: targetSnapshot,
        })
      const contractModel = targetModelId ? targetIndex.index.get(targetModelId) : undefined
      const channelGroups = targetModelId
        ? getModelChannelGroups(targetModelId, targetSnapshot)
        : []
      const targetGroup = overrides.group
        ?? activeRoute?.group
        ?? extractedDetails?.group
        ?? (typeof input.group === 'string' && input.group.trim() ? input.group.trim() : parsedModel.group)
      const detail = buildHubGenerationErrorDetail({
        code: overrides.code ?? (typeof err?.code === 'string' ? err.code : undefined),
        modelId: targetModelId,
        group: targetGroup,
        operation: overrides.operation ?? (typeof input.operation === 'string' ? input.operation : undefined),
        contractModel,
        channelGroups,
        upstreamDetails,
      })
      return attachGenerationErrorDetail(err, detail)
    } catch {
      return err
    }
  }

  // Collection belongs to the persisted provider, never today's composer settings.
  if (isCollectRequest) {
    if (taskRef && !taskRecord && !taskId) {
      throw new OmnimuxError('omnimux-task-not-found', '未找到对应的媒体任务记录，请重新提交生成')
    }
    if (taskRecord && taskRecord.capability !== capability) {
      throw new OmnimuxError('omnimux-invalid-request', '任务媒体类型与取回请求不一致')
    }
    const accountView = taskRecord?.accountViewKey
      ? requireTaskAccountView(taskRecord.accountViewKey) : undefined
    if(taskRecord?.status==='ready'&&taskRecord.artifact?.cachePath&&existsSync(taskRecord.artifact.cachePath)) {
      if(input.dest!==taskRecord.artifact.cachePath){mkdirSync(dirname(input.dest),{recursive:true});copyFileSync(taskRecord.artifact.cachePath,input.dest)}
      return {mode:'live',taskRef:taskRecord.taskRef,taskId:taskRecord.upstreamTaskId??null,dest:input.dest,url:input.dest}
    }
    const effectiveTaskId = taskRecord?.upstreamTaskId || taskId
    if (!effectiveTaskId && !taskRecord?.artifact?.sourceUrl) throw new OmnimuxError('omnimux-invalid-request', '缺少有效的任务标识，无法轮询取回产物')
    let route
    if (taskRecord) {
      const providerId = taskRecord.providerId
      const row = media.providers[providerId]
      const credentialRef = taskRecord.credentialRef || row?.apiKeyEnv
        || (providerId === 'omnimux' ? 'OMNIMUX_API_KEY' : `OMNIMUX_MEDIA_KEY_${String(providerId).toUpperCase()}`)
      route = {
        capability,
        providerId,
        protocol: taskRecord.protocol,
        baseUrl: taskRecord.baseUrl,
        modelId: taskRecord.model,
        group: taskRecord.group,
        apiKeyEnv: credentialRef,
        // Inline credentials are read only from the same configured provider/origin.
        apiKey: row?.baseUrl === taskRecord.baseUrl && row?.protocol === taskRecord.protocol ? row?.apiKey : undefined,
      }
      if (providerId !== 'omnimux' && (input.runtimeSettings || input.credentials?.resolve)) {
        const matches = input.runtimeSettings?.byokProviders?.filter((item) => item && typeof item.provider === 'string'
          && item.provider.trim().toLowerCase() === providerId) || []
        if (input.runtimeSettings && matches.length !== 1) throw new OmnimuxError('omnimux-unconfigured', '原任务来源的供应商身份尚未确认；保留任务，不会沿用其它来源')
        const saved = matches[0]
        const currentOrigin = input.runtimeSettings ? saved?.endpoint?.trim() : row?.baseUrl
        if (!currentOrigin || currentOrigin.replace(/\/+$/, '') !== taskRecord.baseUrl.replace(/\/+$/, '') || saved?.saveState === 'pending') {
          throw new OmnimuxError('omnimux-unconfigured', '原任务来源的凭据尚未确认；保留任务记录，不会重新生成')
        }
        if (!input.credentials?.resolve) throw new OmnimuxError('omnimux-unconfigured', '原任务来源的当前凭据服务不可用；不会沿用调用方密钥')
        const hit = await input.credentials.resolve(credentialRef)
        if (hit?.value?.trim()) {
          route.apiKey = hit.value.trim()
          input = { ...input, env: { [credentialRef]: route.apiKey } }
        } else {
          route.apiKey = undefined
          throw new OmnimuxError('omnimux-unconfigured', '原任务来源的当前专属凭据未配置；不会沿用旧配置密钥')
        }
      }
    } else {
      try {
        route = resolveMediaRoute(capability, input, media, input.env)
      } catch (err) {
        throw enrichFailure(err, { recomputeFromCatalog: true })
      }
    }
    activeRoute = route
    const auth = await resolveTaskAuth(route, input, accountView)
    if (taskRecord?.accountViewKey) requireTaskAccountView(taskRecord.accountViewKey)
    if (taskRecord?.artifact?.sourceUrl) {
      try {
        await downloadMediaFile({ dest: input.dest, url: taskRecord.artifact.sourceUrl, capability, apiKey: auth.apiKey, providerId: route.providerId, fetcher: input.fetcher, signal: input.signal })
      } catch (error) {
        const enriched = enrichFailure(error, {
          operation: taskRecord.operation ?? (typeof input.operation === 'string' ? input.operation : undefined),
        })
        recordMediaCollectionFailure(taskRecord.taskRef, enriched)
        void appendMediaTaskLog({
          event: 'retrieve.failed',
          taskRef: taskRecord.taskRef,
          capability,
          message: enriched instanceof Error ? enriched.message : String(enriched),
        })
        throw enriched
      }
      updateMediaTaskRecord(taskRecord.taskRef, { status: 'ready', collectionError: undefined, collectionErrorCode: undefined,
        artifact: { ...taskRecord.artifact, cachePath: input.dest } })
      return { mode: 'live', taskId: effectiveTaskId || null, taskRef: taskRecord.taskRef, url: taskRecord.artifact.sourceUrl }
    }
    let result
    try {
      result = await finishMediaTask(capability, route, {
        ...input,
        taskId: effectiveTaskId,
        taskPath: taskRecord?.taskPath || input.taskPath,
        submittedAt: taskRecord?.submittedAt ?? input.submittedAt,
        deadlineMs: taskRecord?.deadlineMs ?? input.deadlineMs,
        authKey: auth.apiKey,
      })
    } catch (error) {
      const enriched = enrichFailure(error, {
        operation: taskRecord?.operation ?? (typeof input.operation === 'string' ? input.operation : undefined),
      })
      if (taskRecord) recordMediaCollectionFailure(taskRecord.taskRef, enriched)
      void appendMediaTaskLog({
        event: 'retrieve.failed',
        taskRef: taskRecord?.taskRef,
        capability,
        message: enriched instanceof Error ? enriched.message : String(enriched),
      })
      throw enriched
    }
    if (taskRecord && result.mode === 'live') {
      updateMediaTaskRecord(taskRecord.taskRef, {
        status: 'ready', error: undefined, errorCode: undefined,
        collectionError: undefined, collectionErrorCode: undefined,
        artifact: { cachePath: input.dest, mimeType: `${capability}/${input.dest.split('.').pop() || 'octet-stream'}`, sizeBytes: 0 },
      })
      result.taskRef = taskRecord.taskRef
    }
    return result
  }

  try { assertScenarioRequestIntent(input) }
  catch (cause) { throw new OmnimuxError('omnimux-invalid-request', cause.message) }
  const configuredProvider = input.provider || media.defaultProvider
  const serverConfigured = !input.runtimeSettings && configuredProvider !== 'omnimux'
    && Boolean(media.providers?.[configuredProvider])
  if (serverConfigured) {
    const inline = parseModelAndGroup(input.model).group?.trim().toLowerCase()
    const selected = String(input.group || inline || '').trim().toLowerCase()
    const expected = `byok-${configuredProvider.toLowerCase()}`
    if ((selected && selected !== expected) || (Array.isArray(input.allowedGroups) && input.allowedGroups.length
      && input.allowedGroups.some((group) => group.trim().toLowerCase() !== expected))) {
      throw new OmnimuxError('unknown-group', '显式渠道与已配置媒体服务相互冲突')
    }
  }
  let plan
  try {
    plan = serverConfigured
      ? { finalReq: { ...input, provider: configuredProvider }, requireListed: false, isByok: false }
      : resolveExecutionPlan({ kind: capability, req: input, current: input.runtimeSettings, media, env: input.env })
  } catch (err) {
    if (err?.code === 'unknown-group') throw enrichFailure(err, { recomputeFromCatalog: true })
    throw err
  }
  input = { ...input, ...plan.finalReq, env: input.env ?? plan.finalReq.env, requireListed: plan.requireListed }
  if (plan.isByok) {
    const provider = input.provider
    const choice = resolveScenarioChoice({ ...input.runtimeSettings,
      scenarioBindings: { ...input.runtimeSettings?.scenarioBindings,
        [capability]: { channel: 'byok', provider } } }, capability)
    const keyRef = choice.credentialRef
    const hit = await input.credentials?.resolve?.(keyRef)
    const providerKey = typeof hit?.value === 'string' ? hit.value.trim() : ''
    if (!providerKey) throw new OmnimuxError('omnimux-unconfigured', '此媒体服务的密钥未配置')
    const effectiveModel = parseModelAndGroup(input.model).modelId || choice.model
    const registered = media.providers?.[provider]
    if (!registered || registered.baseUrl?.replace(/\/+$/, '') !== choice.endpoint.replace(/\/+$/, '')) {
      throw new OmnimuxError('needs-provider', '此媒体服务尚未接入对应生成格式；保存配置不代表可以生成')
    }
    media = { ...media, providers: { ...media.providers,
      [provider]: { ...registered, apiKeyEnv: keyRef,
        models: { ...registered.models, [capability]: effectiveModel } } } }
    input = { ...input, provider, model: effectiveModel,
      env: { [keyRef]: providerKey } }
  }

  let route
  try {
    route = resolveMediaRoute(capability, input, media, input.env, runtimeContractIndex.snapshot)
  } catch (err) {
    throw enrichFailure(err, { recomputeFromCatalog: true })
  }
  activeRoute = route
  if (capability === 'video' && route.providerId === 'omnimux' && input.effectiveVideoVersion !== undefined
    && input.effectiveVideoVersion !== findSnapshotModel(runtimeContractIndex.snapshot, route.modelId)?.effectiveVideo?.version) {
    throw enrichFailure(new OmnimuxError('unknown-group', '视频线路规则已更新，请核对当前选择'), { code: 'line_capability_changed' })
  }

  // 基于 requestKey 的幂等查重短路与原子排他占位：若账本中已存在相同调用意图，直接复用任务句柄，杜绝二次提交与扣费
  const requestKey = typeof input.requestKey === 'string' ? input.requestKey.trim() : ''
  let pendingTaskRecord = null
  let taskLock = null
  if (!isCollectRequest && requestKey) {
    const existingRecord = findMediaTaskByRequestKey(requestKey)
    if (existingRecord && existingRecord.capability === capability && existingRecord.model === route.modelId) {
      if (existingRecord.accountViewKey) requireTaskAccountView(existingRecord.accountViewKey)
      if (existingRecord.status === 'ready' && existingRecord.artifact?.cachePath && existsSync(existingRecord.artifact.cachePath)) {
        let finalUrl = existingRecord.artifact.cachePath
        if (input.dest && existingRecord.artifact.cachePath !== input.dest && existsSync(existingRecord.artifact.cachePath)) {
          try {
            mkdirSync(dirname(input.dest), { recursive: true })
            copyFileSync(existingRecord.artifact.cachePath, input.dest)
            finalUrl = input.dest
          } catch {
            // copy 失败仍回退 cachePath
          }
        }
        return {
          mode: 'live',
          taskId: existingRecord.upstreamTaskId || existingRecord.taskRef,
          taskRef: existingRecord.taskRef,
          url: finalUrl,
        }
      }
      if (existingRecord.status === 'ready') {
        if (!existingRecord.upstreamTaskId && !existingRecord.artifact?.sourceUrl) throw new OmnimuxError('omnimux-artifact-unavailable', '原生成文件已不可用；不会自动重新生成')
        return executeOmnimuxMedia(capability, { ...input, taskRef: existingRecord.taskRef, taskId: existingRecord.upstreamTaskId })
      }
      if (existingRecord.status === 'failed' && existingRecord.upstreamTaskId) {
        throw new OmnimuxError('omnimux-task-conflict', '原任务结果需按任务引用核实，不能以相同请求标识重新提交')
      }
      if (existingRecord.status === 'submitted' || (existingRecord.status === 'submitting' && existingRecord.upstreamTaskId)) {
        return {
          mode: 'submitted',
          taskId: existingRecord.upstreamTaskId || null,
          taskRef: existingRecord.taskRef,
          url: null,
        }
      }
    }

    // 审查意见 1 & 2 & 3: 建立确定性排他占位锁，防止高并发瞬时重复提交
    taskLock = acquireMediaTaskLock(requestKey)
    if (!taskLock.acquired) {
      const concurrentRecord = findMediaTaskByRequestKey(requestKey)
      if (concurrentRecord && concurrentRecord.capability === capability && concurrentRecord.model === route.modelId) {
        if (concurrentRecord.accountViewKey) requireTaskAccountView(concurrentRecord.accountViewKey)
        if (concurrentRecord.status === 'submitted' || (concurrentRecord.status === 'submitting' && concurrentRecord.upstreamTaskId)) {
          return {
            mode: 'submitted',
            taskId: concurrentRecord.upstreamTaskId || null,
            taskRef: concurrentRecord.taskRef,
            url: null,
          }
        }
      }
      throw new OmnimuxError('omnimux-task-conflict', 'A matching media task is already being submitted')
    }
  }

  try {
    // Accepted request keys can still be recovered after the catalog changes.
    // Stop new submissions before any asset probe, credential use or transport.
    if (route.lineSelectionRequired) {
      throw enrichFailure(new OmnimuxError('unknown-group', `模型 ${route.modelId} 没有可用的默认线路，请选择可用线路并传入 group`))
    }
    const prompt = typeof input.prompt === 'string' ? input.prompt : ''
  const deferVisualPrompt = input.deferVisualPrompt === true && (capability === 'image' || capability === 'video')
  const seam = CAPABILITY_SEAM[capability] ?? capability
  const assets = await probeMediaAssets(input, {
    capability,
    seam,
    ffmpegResolver: input.ffmpegResolver,
    execFileFn: input.execFileFn,
  })

  // Media providers (fal, openai, openrouter, siliconflow, custom, byok) are external endpoints.
  // Skip the submit guard for them; the endpoint decides what it accepts.
  const isByok = isExternalMediaProvider(route.providerId)
  let guardPlan = null
  let guardRequest = null
  if (isByok) {
    guardPlan = {
      plan: null,
      byok: true,
      prompt,
      modelId: route.modelId,
      // A BYOK endpoint speaks the generic speech shape; ride the synchronous
      // channel unless the caller named another operation.
      operationId: typeof input.operation === 'string' && input.operation.trim()
        ? input.operation.trim()
        : (capability === 'audio' ? 'text_to_speech' : undefined),
    }
  } else {
    guardRequest = {
      prompt,
      model: route.modelId,
      group: splitRoutingCandidate(route.candidates[0] || route.modelId).group ?? route.group,
      quality: input.quality,
      size: input.size,
      version: input.version,
      complexity: input.complexity,
      background: input.background,
      n: input.n,
      operation: input.operation,
      effectiveVideoVersion: input.effectiveVideoVersion,
      speech: input.speech,
      duration: input.duration,
      voice: input.voice,
      style: input.style,
      instrumental: input.instrumental,
      speed: input.speed,
      format: input.format,
      aspectRatio: input.aspectRatio,
      resolution: input.resolution,
      sound: input.sound,
      seed: input.seed,
      watermark: input.watermark,
      outputFormat: input.outputFormat,
      referenceTaskType: input.referenceTaskType,
      generationType: input.generationType,
      returnLastFrame: input.returnLastFrame,
      webSearch: input.webSearch,
      nsfwCheck: input.nsfwCheck,
      fileUrl: input.fileUrl,
      linkUrl: input.linkUrl,
      assets,
      capability,
      seam,
    }
    try {
      guardPlan = assertGuardSubmit(guardRequest,
      {
        index: runtimeContractIndex.index,
        seam,
        capability,
        outputType: capability === 'video' || capability === 'image' || capability === 'audio' ? capability : undefined,
        requireListed: input.requireListed,
        snapshot: runtimeContractIndex.snapshot,
        deferVisualPrompt,
      },
    )
    } catch (guardError) {
      throw enrichFailure(guardError, { group: guardRequest.group })
    }
  }

  const gatewayProtocol = guardPlan.operation?.gatewayProtocol
  const managedVideo = capability === 'video' && !isByok
    && guardPlan.model?.effectiveVideoVersion !== undefined
  const taskPath = taskPathFor(capability, route.modelId, gatewayProtocol)
  if (managedVideo) assertEffectiveVideoRouteCurrent(route, plannedCatalog, enrichFailure)

  const mappedInput = mapOmnimuxInput(capability, {
    prompt: guardPlan.prompt,
    model: guardPlan.modelId,
    duration: input.duration,
    image: input.image,
    speech: input.speech,
    audio: input.audio,
    references: input.references,
    audioTrack: input.audioTrack,
    voice: input.voice,
    style: input.style,
    instrumental: input.instrumental,
    speed: input.speed,
    aspectRatio: input.aspectRatio,
    resolution: input.resolution,
    operation: guardPlan.operationId,
    guardPlan,
  })

  // Local CLI speech models (gemini-3.8-flash-tts) run directly via opencli without remote auth
  if (capability === 'audio' && guardPlan.operationId === 'text_to_speech' && guardPlan.modelId === 'gemini-3.8-flash-tts') {
    return generateCliSpeech({
      route,
      guardPlan,
      payload: mappedInput,
      dest: input.dest,
      signal: input.signal,
      runner: input.cliRunner,
    })
  }

  // ComfyUI 专属 GPU 算力实例（工作流 U06，docs/comfyui-instance-api-spec.md）：
  // 画布/调用方以 minimax-h3@comfyui 显式选中「全能参考版」渠道组时才命中；
  // 该实例自有多模态素材上传与任务队列，不依赖云端网关凭据，未配置地址时响亮失败。
  if (!managedVideo && isComfyUiVideoRoute({ capability, group: route.group, candidates: route.candidates, modelId: guardPlan.modelId })) {
    return generateComfyUiVideo({
      payload: mappedInput,
      dest: input.dest,
      signal: input.signal,
      env: input.env,
      fetcher: input.fetcher,
      deadlineMs: input.deadlineMs,
      pollIntervalMs: input.pollIntervalMs,
    })
  }

  const accountView = managedVideo ? assertEffectiveVideoRouteCurrent(route, plannedCatalog, enrichFailure) : undefined
  const auth = await resolveTaskAuth(route, input, accountView)
  if (managedVideo) assertEffectiveVideoRouteCurrent(route, plannedCatalog, enrichFailure)

  const wait = input.wait !== false
  const shouldHost = (input.uploadLocalAssets ?? !input.runtime) && isRemoteGateway(route.baseUrl) && Boolean(auth.apiKey)
  const useReferenceStorage = ['image', 'video', 'audio'].includes(capability) && input.runtimeSettings?.referenceStorage?.enabled === true
  const hostH3Metadata = !isByok && guardPlan.modelId === H3_AUTODL_MODEL
  const resolveHostedPayload = (payload) => (
    useReferenceStorage
      ? prepareReferencePayload(payload, {
        config: input.runtimeSettings.referenceStorage,
        expectedAssets: assets,
        credentials: input.credentials,
        signal: input.signal,
        hostH3Metadata,
      })
      : shouldHost
        ? hostLocalAssetsIfNeeded(payload, {
          baseUrl: route.baseUrl,
          apiKey: auth.apiKey,
          fetcher: input.fetcher,
          signal: input.signal,
          hostH3Metadata,
        })
        : payload
  )

  if (capability === 'audio' && guardPlan.operationId === 'text_to_speech') {
    const hasSpeechRef = typeof mappedInput.reference_audio === 'string'
      || (Array.isArray(mappedInput.references) && mappedInput.references.length > 0)
    const speechPayload = hasSpeechRef ? await resolveHostedPayload(mappedInput) : mappedInput
    if (
      !isByok
      && guardPlan.modelId === 'indextts-2'
      && typeof speechPayload.reference_audio === 'string'
      && isLocalMediaSource(speechPayload.reference_audio)
      && !/^data:/i.test(speechPayload.reference_audio.trim())
    ) {
      throw new OmnimuxError(
        'omnimux-invalid-request',
        'indextts-2 text_to_speech requires reference_audio to be a hosted HTTP(S) URL or data URI; local paths cannot be sent unhosted to /v1/audio/speech',
        { details: { model: guardPlan.modelId, operation: guardPlan.operationId, field: 'reference_audio' } },
      )
    }
    return generateSpeech({
      route, guardPlan, payload: speechPayload, apiKey: auth.apiKey,
      dest: input.dest, fetcher: input.fetcher, signal: input.signal,
    })
  }

  const finalInput = await resolveHostedPayload(mappedInput)

  if (
    !isByok
    && guardPlan.modelId === 'indextts-2'
    && guardPlan.operationId === 'voice_clone'
    && typeof finalInput.prompt_simple === 'string'
    && (isLocalMediaSource(finalInput.prompt_simple) || !/^https?:\/\//i.test(finalInput.prompt_simple.trim()))
  ) {
    throw new OmnimuxError(
      'omnimux-invalid-request',
      'indextts-2 voice_clone requires prompt_simple to be a public HTTP(S) URL; local paths and data: URIs cannot be sent unhosted to /v1/tasks/autodl',
      { details: { model: guardPlan.modelId, operation: guardPlan.operationId, field: 'prompt_simple' } },
    )
  }

  if (managedVideo) assertEffectiveVideoRouteCurrent(route, plannedCatalog, enrichFailure)
  {
      pendingTaskRecord = createMediaTaskRecord({
        capability,
        model: route.modelId,
        operation: input.operation,
        providerId: route.providerId,
        protocol: route.protocol || 'openai-media',
        baseUrl: route.baseUrl,
        wireModel: route.wireModel || route.modelId,
        group: route.group,
        taskPath,
        requestKey,
        credentialRef: route.apiKeyEnv,
        ...(managedVideo && plannedCatalog.accountViewKey ? { accountViewKey: plannedCatalog.accountViewKey } : {}),
      })
      saveMediaTaskRecord(pendingTaskRecord)
  }

  // Canvas visual prompts can be checked by the selected endpoint. Other
  // official requests use their validated operation-specific wire fields.
  const promptRequired = isByok && !deferVisualPrompt
  let result
  let acceptedRoute = route
  const isChannelRouting = Boolean(route.group || route.candidates?.some((c) => c.includes('@')))
  const candidates = (route.candidates && route.candidates.length > 0 ? route.candidates : [route.modelId])
    .slice(0, isChannelRouting ? 4 : 2)
  for (const [attempt, candidate] of candidates.entries()) {
    let submitted = false
    // A candidate carries routing intent as `model@wireGroup`. The group travels
    // as its own header, so the model id sent upstream must be the bare id — not
    // the candidate string, which the gateway would read as an unknown model.
    const { modelId: candidateModelId, group: candidateGroup } = splitRoutingCandidate(candidate)
    const candidateRoute = { ...route, modelId: candidateModelId || route.modelId, group: candidateGroup ?? route.group, taskPath, gatewayProtocol }
    const onSubmitted = (upstreamTaskId) => {
      submitted = true
      acceptedRoute = candidateRoute
      updateMediaTaskRecord(pendingTaskRecord.taskRef, {
        status: 'submitted', upstreamTaskId,
        wireModel: candidateRoute.modelId, group: candidateRoute.group,
        credentialRef: candidateRoute.apiKeyEnv,
      })
      void appendMediaTaskLog({
        event: 'submit.accepted',
        taskRef: pendingTaskRecord.taskRef,
        requestKey,
        capability,
        model: candidateRoute.modelId,
        channel: candidateRoute.group,
        attempt,
      })
    }
    const runtime = input.runtime ?? createProtocolRuntime(candidateRoute, input.fetcher, auth.apiKey, onSubmitted, promptRequired)
    try {
      acceptedRoute = candidateRoute
      if (!managedVideo && !isByok && guardRequest) {
        const candidateRow = getModelChannelGroups(route.modelId).find((row) =>
          (row.wireModel || route.modelId) === candidateRoute.modelId
          && (row.wireGroup || row.id) === candidateRoute.group)
        const candidateGroupId = candidateRow?.id || candidateRoute.group
        const constraints = candidateRow?.constraints
        if (constraints?.operations?.length && !constraints.operations.includes(guardPlan.operationId)) {
          throw enrichFailure(
            new OmnimuxError('omnimux-invalid-request', '所选备用线路不支持此生成操作'),
            { modelId: route.modelId, group: candidateGroupId, operation: guardPlan.operationId },
          )
        }
        // Gateway Contract v2 defaults are applied by the guard and must not be
        // read as caller intent when the caller supplied the field. But when the
        // caller omitted it, the resolved final value (guard default) is what the
        // line would actually submit — a fixed/only line must still reject it
        // instead of silently carrying the head tier default into the fallback.
        const gatewayModel = runtimeContractIndex.index.get(guardPlan.modelId)?.gatewaySource === true
        for (const [key, domain] of Object.entries(constraints?.parameters || {})) {
          const value = gatewayModel && guardRequest[key] !== undefined
            ? guardRequest[key]
            : (finalInput[key] ?? guardRequest[key])
          if (value === undefined) continue
          if ((domain.fixed !== undefined && value !== domain.fixed)
            || (Array.isArray(domain.only) && !domain.only.includes(value))
            || (typeof domain.min === 'number' && value < domain.min)
            || (typeof domain.max === 'number' && value > domain.max)) {
            throw enrichFailure(
              new OmnimuxError('omnimux-invalid-request', `${key} 不满足备用线路限制${domain.fixed !== undefined ? `：${domain.fixed}` : ''}`),
              { modelId: route.modelId, group: candidateGroupId, operation: guardPlan.operationId },
            )
          }
        }
        try {
          assertGuardSubmit({ ...guardRequest, group: candidateGroupId }, {
            index: runtimeContractIndex.index, seam, capability, outputType: capability, requireListed: input.requireListed, deferVisualPrompt,
          })
        } catch (guardError) {
          throw enrichFailure(guardError, {
            modelId: route.modelId,
            group: candidateGroupId,
            operation: guardPlan.operationId,
          })
        }
      }
      // Pools may cross image protocols. Re-admit each candidate against the
      // original logical intent; never reuse beta size fields on a pixel line.
      let candidateInput = finalInput
      if (!isByok && route.modelId === 'gpt-image-2.5') {
        let remapped
        try {
          remapped = assertGuardSubmit({ ...guardRequest, group: candidateRoute.group }, {
            index: runtimeContractIndex.index, seam, capability, outputType: capability, requireListed: input.requireListed, deferVisualPrompt,
          }).vendorPayload
        } catch (guardError) {
          throw enrichFailure(guardError, {
            modelId: route.modelId,
            group: candidateRoute.group,
            operation: guardPlan?.operationId ?? input.operation,
          })
        }
        // Asset hosting is independent of the line's size protocol. Preserve its
        // public URLs and remap only the line-dependent generation parameters.
        candidateInput = { ...finalInput }
        for (const key of ['size', 'resolution', 'quality', 'n', 'version', 'complexity', 'background', 'output_format', 'seed', 'watermark']) {
          delete candidateInput[key]
          if (remapped[key] !== undefined) candidateInput[key] = remapped[key]
        }
      }
      result = await runtime.execute({
        providerId: route.providerId,
        modelId: `${route.providerId}-${capability}`,
        input: { ...candidateInput, model: candidateModelId || candidate },
        // Covers submit *and* the poll this same call performs when it waits
        // (`metadata.wait`): the outer budget must sit above the poll deadline,
        // otherwise runtime-kit's own abort replaces `omnimux-task-timeout`.
        timeoutMs: MEDIA_EXECUTION_BUDGET_MS,
        metadata: { wait, onSubmitted },
        ...(input.signal ? { signal: input.signal } : {}),
      })
      break
    } catch (error) {
      const unwrapped = unwrapAdapterError(error)
      void appendMediaTaskLog({
        event: 'submit.failed',
        taskRef: pendingTaskRecord.taskRef,
        requestKey,
        capability,
        model: candidateModelId || candidate,
        channel: candidateGroup ?? route.group,
        upstreamCode: typeof unwrapped?.code === 'string' ? unwrapped.code : undefined,
        httpStatus: typeof unwrapped?.status === 'number' ? unwrapped.status : undefined,
        attempt,
        message: unwrapped?.message ?? (error instanceof Error ? error.message : String(error)),
      })
      const failOverrides = {
        modelId: route.modelId,
        group: candidateGroup ?? route.group,
        operation: guardPlan?.operationId ?? input.operation,
        rawError: error,
      }
      const classified = classifyQuotaFailure({ error, cause: error, message: error?.message })
      if (classified.kind === 'quota-exceeded') {
        throw enrichFailure(new OmnimuxError('quota-exceeded', classified.message), failOverrides)
      }
      // A group plan may still succeed on its next group when this one is
      // forbidden or does not serve the model. A plain alias fallback must not:
      // "model not found" tells the alias nothing new, so it keeps the narrow
      // channel-evidence rule.
      const channelUnavailable = unwrapped?.code === 'CHANNEL_UNAVAILABLE'
        || classified.kind === 'channel-unavailable'
        || (isChannelRouting ? hasGroupFailoverEvidence(unwrapped) : hasChannelEvidence(unwrapped))
      if (channelUnavailable && classified.kind === 'needs-omnimux') {
        throw enrichFailure(new OmnimuxError(classified.code, classified.message), failOverrides)
      }
      if (channelUnavailable && !submitted && !input.signal?.aborted && attempt + 1 < candidates.length) continue
      if (classified.kind === 'channel-unavailable' && unwrapped?.code !== 'CHANNEL_UNAVAILABLE') {
        throw enrichFailure(new OmnimuxError(classified.code, classified.message), failOverrides)
      }
      throw enrichFailure(unwrapped, failOverrides)
    }
  }

  if (!guardPlan?.byok) {
    assertGuardOutput(guardPlan, result, { capability })
  }

  const url = result.outputs.find((item) => item.type === capability)?.url
  const submittedId = result.taskId ?? null
  if (url) updateMediaTaskRecord(pendingTaskRecord.taskRef, {
    status: 'submitted', artifact: { sourceUrl: url }, wireModel: acceptedRoute.modelId, group: acceptedRoute.group,
  })
  if (submittedId) {
    updateMediaTaskRecord(pendingTaskRecord.taskRef, {
      status: 'submitted', upstreamTaskId: submittedId,
      wireModel: acceptedRoute.modelId, group: acceptedRoute.group,
    })
  }
  if (!wait && !url) {
    if (!submittedId) {
      throw new OmnimuxError('omnimux-invalid-response', 'submit returned no task_id')
    }
    return { mode: 'submitted', taskId: submittedId, taskRef: pendingTaskRecord.taskRef, url: null }
  }

  if (!url) {
    throw new OmnimuxError('omnimux-invalid-response', `runtime completed without a ${capability} url`)
  }
  await downloadMediaFile({
    dest: input.dest,
    url,
    capability,
    apiKey: auth.apiKey,
    providerId: route.providerId,
    fetcher: input.fetcher,
    signal: input.signal,
    sleep: input.sleep,
  })

  // wait: true 同步生成模式下，成功下载后同样持久化 ready 账本，确保相同 requestKey 命中完成态缓存。
  // 上游同步出图时（wait:false 也直接拿到 url）：更新提交前创建的 pendingTaskRecord 同一条记录为
  // ready，不再另起孤儿 submitting 记录，并把 taskRef 返回给前端续传（#3011）。
  updateMediaTaskRecord(pendingTaskRecord.taskRef, {
    status: 'ready',
    upstreamTaskId: submittedId || undefined,
    artifact: {
      cachePath: input.dest,
      mimeType: `${capability}/${input.dest.split('.').pop() || 'octet-stream'}`,
      sizeBytes: 0,
    },
  })
  return { mode: 'live', taskId: submittedId, url, taskRef: pendingTaskRecord.taskRef }
} catch (submitError) {
  // 提交链路任何失败都要把占位记录标为 failed：否则账本永远停在 submitting，
  // 前端刷新续传时会误判为“已中断”（#3011）
  if (pendingTaskRecord) {
    try {
      const current = getMediaTaskRecord(pendingTaskRecord.taskRef)
      if (current?.upstreamTaskId || current?.artifact?.sourceUrl) {
        recordMediaCollectionFailure(pendingTaskRecord.taskRef, submitError)
        if (submitError && typeof submitError === 'object') {
          submitError.taskRef = pendingTaskRecord.taskRef
          submitError.recoverable = submitError.code !== 'omnimux-failed'
        }
      }
      else updateMediaTaskRecord(pendingTaskRecord.taskRef, {
        status: 'failed',
        error: submitError instanceof Error ? submitError.message : String(submitError),
        errorCode: typeof submitError?.code === 'string' ? submitError.code : undefined,
      })
    } catch (ledgerError) {
      console.warn('[media] failure diagnostic could not be persisted:', ledgerError.message)
    }
  }
  throw submitError
} finally {
  taskLock?.release()
}
}

/**
 * Poll a task by id and download its artifact — the hub's reconcile entry.
 *
 * Issue #1382: this path reads no process-local state (the hub keeps no task
 * ledger), which is exactly why it can finish a task submitted by a *previous*
 * process. What it gained here is a bound and an anchor: `submittedAt` (the
 * persisted first-submit time) fixes the deadline so a restart cannot restart
 * the clock, and past that deadline the call fails immediately without issuing
 * a single request.
 *
 * @param {string} capability
 * @param {ReturnType<typeof resolveMediaRoute>} route
 * @param {{
 *   dest: string,
 *   taskId: string,
 *   fetcher?: typeof fetch,
 *   signal?: AbortSignal,
 *   authKey?: string,
 *   env?: Record<string, string | undefined>,
 *   store?: { resolve: () => Promise<string | undefined> },
 *   credentials?: { resolve: (ref: string) => Promise<{ value?: string } | undefined> },
 *   submittedAt?: number,
 *   deadlineMs?: number,
 *   pollIntervalMs?: number,
 *   requestTimeoutMs?: number,
 *   sleep?: (ms: number) => Promise<void>,
 * }} input
 */
export async function finishMediaTask(capability, route, input) {
  let apiKey = input.authKey
  if (apiKey === undefined) {
    const auth = await resolveMediaAuth(route, {
      env: input.env,
      store: input.store,
      credentials: input.credentials,
    })
    apiKey = auth.apiKey
  }
  const done = await pollOpenAiMediaTask({
    fetcher: withRoutingGroup(input.fetcher ?? fetch, route.group).fetcher,
    baseUrl: route.baseUrl,
    apiKey,
    taskId: input.taskId,
    capability,
    // The protocol derives the poll path and artifact handling from the submit
    // lane, including when the caller only has a task ID and no ledger record.
    taskPath: input.taskPath ?? taskPathFor(capability, route.modelId),
    signal: input.signal,
    // This is the reconcile entry a canvas node reports through, so it opts into
    // the detail read that names a terminal failure's cause (Issue #2092).
    resolveFailureReason: true,
    ...(input.submittedAt !== undefined ? { submittedAt: input.submittedAt } : {}),
    ...(input.deadlineMs !== undefined ? { deadlineMs: input.deadlineMs } : {}),
    ...(input.pollIntervalMs !== undefined ? { pollIntervalMs: input.pollIntervalMs } : {}),
    ...(input.requestTimeoutMs !== undefined ? { requestTimeoutMs: input.requestTimeoutMs } : {}),
    ...(input.sleep !== undefined ? { sleep: input.sleep } : {}),
  })
  const url = pickMediaUrl(done)
  if (!url) {
    throw new OmnimuxError('omnimux-invalid-response', `task ${input.taskId} completed without a ${capability} url`)
  }
  // A poll has no original submit operation to recover, but it still crosses
  // the output boundary. Validate the completed result shape here; the
  // download layer below validates the response MIME before it writes bytes.
  assertGuardOutput(
    { operation: { output: { type: capability } } },
    { mode: 'live', outputs: [{ type: capability, url }] },
    { capability },
  )
  await downloadMediaFile({
    dest: input.dest,
    url,
    capability,
    apiKey,
    providerId: route.providerId,
    fetcher: input.fetcher,
    signal: input.signal,
  })
  return { mode: 'live', taskId: input.taskId, url }
}

function assertEffectiveVideoRouteCurrent(route, plannedCatalog, enrichFailure) {
  const view = resolveCurrentSnapshot()
  if (view.accountViewKey !== plannedCatalog.accountViewKey) {
    const err = new OmnimuxError('unknown-group', '账号已切换，请重新选择视频线路')
    throw enrichFailure ? enrichFailure(err, { code: 'line_capability_changed', snapshot: view.snapshot }) : err
  }
  if (view.accountViewKey && typeof view.resolveGenerationKey !== 'function') {
    throw new OmnimuxError('needs-omnimux', '无法验证所选账号的生成服务密钥')
  }
  const current = view.snapshot
  const plannedSnapshot = plannedCatalog.snapshot
  if (current === plannedSnapshot) return view
  const wireGroup = splitRoutingCandidate(route.candidates[0]).group
  const planned = findSnapshotModel(plannedSnapshot, route.modelId)
  const latest = findSnapshotModel(current, route.modelId)
  if (!latest?.effectiveVideo || latest.effectiveVideo.version !== planned?.effectiveVideo?.version
    || !getModelChannelGroups(route.modelId, current).some((line) => line.wireGroup === wireGroup)
    || snapshotGroupRatio(current, wireGroup) !== snapshotGroupRatio(plannedSnapshot, wireGroup)
    || JSON.stringify(latest.billing) !== JSON.stringify(planned.billing)
    || JSON.stringify(latest.billingQuote ?? null) !== JSON.stringify(planned.billingQuote ?? null)) {
    const err = new OmnimuxError('unknown-group', '视频线路的能力、权限或价格已变更，请重新选择后生成')
    throw enrichFailure ? enrichFailure(err, { code: 'line_capability_changed', snapshot: current }) : err
  }
  return view
}

function requireTaskAccountView(accountViewKey) {
  const view = resolveCurrentSnapshot()
  if (view.accountViewKey !== accountViewKey || typeof view.resolveGenerationKey !== 'function') {
    throw new OmnimuxError('needs-omnimux', '请切回提交任务的账号，再查询原生成任务')
  }
  return view
}

async function resolveTaskAuth(route, input, accountView) {
  const resolveGenerationKey = accountView?.resolveGenerationKey
  const auth = await resolveMediaAuth(route, {
    env: input.env,
    store: input.store,
    credentials: input.credentials,
    allowMissingOfficialKey: typeof resolveGenerationKey === 'function',
  })
  if (typeof resolveGenerationKey !== 'function') return auth
  const apiKey = await resolveGenerationKey({ apiKey: auth.apiKey || undefined, baseUrl: route.baseUrl })
  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    throw new OmnimuxError('needs-omnimux', '所选账号没有可用的生成服务密钥')
  }
  return { apiKey, authType: 'api-key' }
}

/**
 * @param {ReturnType<typeof resolveMediaRoute>} route
 * @param {typeof fetch} [fetcher]
 * @param {string} [apiKey]
 * @param {(taskId: string) => void} [onSubmitted]
 * @param {boolean} [promptRequired]
 */
function createProtocolRuntime(route, fetcher, apiKey = route.apiKey, onSubmitted, promptRequired) {
  if (route.protocol === 'openai-media') {
    return createOpenAiMediaRuntime({
      fetcher,
      apiKey: apiKey || '',
      baseUrl: route.baseUrl,
      providerId: route.providerId,
      modelId: route.modelId,
      capability: route.capability,
      group: route.group,
      taskPath: route.taskPath,
      gatewayProtocol: route.gatewayProtocol,
      onSubmitted,
      promptRequired,
    })
  }
  throw new OmnimuxError('unknown-protocol', `unsupported media protocol '${route.protocol}'`)
}

/**
 * Split a routing candidate `model@wireGroup` into its two halves.
 *
 * Routing candidates are *gateway* ids, not product ids: `gatewayCandidates`
 * deliberately keeps every upstream-accepted spelling (e.g. `seedance-2-0-fast`
 * and `seedance-2.0-fast`) so the alias retry can walk them in order. Resolving
 * the candidate through the product-id normalizer would collapse those spellings
 * into one and silently drop the retry, so this split stays literal.
 *
 * @param {unknown} candidate
 * @returns {{ modelId: string, group: string | null }}
 */
function splitRoutingCandidate(candidate) {
  const raw = typeof candidate === 'string' ? candidate.trim() : ''
  if (!raw) return { modelId: '', group: null }
  const atIndex = raw.indexOf('@')
  if (atIndex <= 0) return { modelId: raw, group: null }
  const modelId = raw.slice(0, atIndex).trim()
  const group = raw.slice(atIndex + 1).trim()
  if (!modelId) return { modelId: raw, group: null }
  return { modelId, group: group || null }
}
