import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { OmnimuxError } from './errors.js'
import {
  attachGenerationErrorDetail,
  buildHubGenerationErrorDetail,
  parseUpstreamStructuredError,
} from './generation-error-detail.js'
import { downloadMediaFile } from './job.js'
import { parseMediaConfig, resolveMediaRoute } from './route.js'
import { mapOmnimuxInput, taskPathFor } from './vendors/omnimux.js'
import { H3_AUTODL_MODEL } from './vendors/autodl-h3.js'
import {
  assertGuardOutput,
  assertGuardSubmit,
} from '../catalog/contract/submit-guard/index.js'
import { probeMediaAssets } from './asset-probe.js'
import { prepareReferencePayload } from '../reference-storage/prepare.js'
import { generateComfyUiVideo, isComfyUiVideoRoute } from './comfyui-instance.js'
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
  isAmbiguousMediaTask,
  isTerminalMediaFailure,
} from './task-store.js'
import {
  EXTERNAL_MEDIA_PROVIDERS,
  isExternalMediaProvider,
  deriveMediaIdempotencyKey,
  isAmbiguousSubmitError,
} from './submit-safety.js'
import { evaluateMediaCostGuard, assertMediaBudget } from './cost-guard.js'
import { hostLocalAssetsIfNeeded, isLocalMediaSource, isRemoteGateway } from './gateway-upload.js'
import { resolveHubMediaFields } from './resolve-input.js'
import { resolveScenarioChoice, assertScenarioRequestIntent } from '../settings/runtime-mode.js'
import { resolveExecutionPlan } from './execution-plan.js'
import { parseModelAndGroup, getModelChannelGroups } from '../catalog/serving/channel-groups.js'
import { getRuntimeContractIndex } from '../catalog/runtime-index.js'
import { resolveCurrentSnapshot } from '../catalog/cloud/current.js'
import { findSnapshotModel } from '../catalog/cloud/view.js'
import {
  assertEffectiveVideoRouteCurrent,
  collectMediaTask,
  finishMediaTask,
  requireTaskAccountView,
  resolveTaskAuth,
  splitRoutingCandidate,
} from './collect.js'
import { dispatchMediaCandidates } from './candidate-dispatch.js'
export { probeMediaAssets } from './asset-probe.js'
export { hostLocalAssetsIfNeeded, uploadMediaToGateway, isLocalMediaSource } from './gateway-upload.js'
export { finishMediaTask, EXTERNAL_MEDIA_PROVIDERS, isExternalMediaProvider }

const CAPABILITY_SEAM = Object.freeze({
  video: 'videoGenerate',
  image: 'imageGenerate',
  audio: 'audioGenerate',
})

const KNOWN_CAPABILITIES = Object.freeze(['image', 'video', 'audio'])

/**
 * Build a best-effort error enricher that attaches hub catalog metadata and
 * any upstream structured details to failures without masking the original error.
 */
function createMediaErrorEnricher({ input, runtimeContractIndex, getActiveRoute }) {
  return (err, overrides = {}) => {
    try {
      const targetSnapshot = overrides.snapshot ?? runtimeContractIndex.snapshot
      const parsedModel = parseModelAndGroup(input.model)
      const extractedDetails = parseUpstreamStructuredError(err?.details)
        ?? parseUpstreamStructuredError(overrides.rawError)
        ?? parseUpstreamStructuredError(err)
      const upstreamDetails = overrides.recomputeFromCatalog ? undefined : extractedDetails
      const activeRoute = getActiveRoute()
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
}

/**
 * Mark an open ledger record failed (or preserve recoverable retrieval state
 * once upstream accepted a taskId/sourceUrl) when submission aborts or rejects.
 */
function persistSubmitFailure(pendingTaskRecord, submitError) {
  if (!pendingTaskRecord) return
  try {
    const current = getMediaTaskRecord(pendingTaskRecord.taskRef)
    if (current?.upstreamTaskId || current?.artifact?.sourceUrl) {
      recordMediaCollectionFailure(pendingTaskRecord.taskRef, submitError)
      if (submitError && typeof submitError === 'object') {
        submitError.taskRef = pendingTaskRecord.taskRef
        submitError.recoverable = !isTerminalMediaFailure(submitError)
      }
    } else {
      const ambiguous = submitError?.ambiguous === true || isAmbiguousSubmitError(submitError, { submitted: false })
      updateMediaTaskRecord(pendingTaskRecord.taskRef, {
        status: ambiguous ? 'ambiguous' : 'failed',
        ...(ambiguous ? { ambiguous: true } : {}),
        error: submitError instanceof Error ? submitError.message : String(submitError),
        errorCode: typeof submitError?.code === 'string' ? submitError.code : undefined,
      })
      if (ambiguous && submitError && typeof submitError === 'object') {
        submitError.ambiguous = true
        submitError.taskRef = pendingTaskRecord.taskRef
        if (pendingTaskRecord.idempotencyKey) submitError.idempotencyKey = pendingTaskRecord.idempotencyKey
      }
    }
  } catch (ledgerError) {
    console.warn('[media] failure diagnostic could not be persisted:', ledgerError.message)
  }
}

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
  const plannedCatalog = input.catalogView != null
    ? (input.snapshot != null ? { ...input.catalogView, snapshot: input.snapshot } : input.catalogView)
    : (input.snapshot != null ? { snapshot: input.snapshot } : resolveCurrentSnapshot())
  const runtimeContractIndex = getRuntimeContractIndex({
    ...(input.catalogIndex ? { localIndex: input.catalogIndex } : {}),
    snapshot: plannedCatalog.snapshot,
  })
  /** @type {ReturnType<typeof resolveMediaRoute> | undefined} */
  let activeRoute
  const enrichFailure = createMediaErrorEnricher({
    input,
    runtimeContractIndex,
    getActiveRoute: () => activeRoute,
  })

  // Collection belongs to the persisted provider, never today's composer settings.
  if (isCollectRequest) {
    return collectMediaTask({
      capability,
      input,
      taskRef,
      taskId,
      taskRecord,
      media,
      enrichFailure,
      setActiveRoute: (route) => { activeRoute = route },
    })
  }

  input = await resolveHubMediaFields(input, {
    mediaResolver: input.mediaResolver,
    sessionId: input.sessionId,
    signal: input.signal,
  })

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
      : resolveExecutionPlan({
        kind: capability,
        req: input,
        current: input.runtimeSettings,
        media,
        env: input.env,
        snapshot: plannedCatalog.snapshot,
      })
  } catch (err) {
    if (err?.code === 'unknown-group') throw enrichFailure(err, { recomputeFromCatalog: true })
    throw err
  }
  input = { ...input, ...plan.finalReq, env: input.env ?? plan.finalReq.env, requireListed: plan.requireListed }
  const isDryRun = input.dryRun === true || input.dry_run === true
  if (plan.isByok) {
    const provider = input.provider
    const choice = resolveScenarioChoice({
      ...input.runtimeSettings,
      scenarioBindings: {
        ...input.runtimeSettings?.scenarioBindings,
        [capability]: { channel: 'byok', provider },
      },
    }, capability)
    const keyRef = choice.credentialRef
    let nextEnv = input.env ?? {}
    if (!isDryRun) {
      const hit = await input.credentials?.resolve?.(keyRef)
      const providerKey = typeof hit?.value === 'string' ? hit.value.trim() : ''
      if (!providerKey) throw new OmnimuxError('omnimux-unconfigured', '此媒体服务的密钥未配置')
      nextEnv = { [keyRef]: providerKey }
    }
    const effectiveModel = parseModelAndGroup(input.model).modelId || choice.model
    const registered = media.providers?.[provider]
    if (!registered || registered.baseUrl?.replace(/\/+$/, '') !== choice.endpoint.replace(/\/+$/, '')) {
      throw new OmnimuxError('needs-provider', '此媒体服务尚未接入对应生成格式；保存配置不代表可以生成')
    }
    media = {
      ...media,
      providers: {
        ...media.providers,
        [provider]: {
          ...registered,
          apiKeyEnv: keyRef,
          models: { ...registered.models, [capability]: effectiveModel },
        },
      },
    }
    input = {
      ...input,
      provider,
      model: effectiveModel,
      env: nextEnv,
    }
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
  if (!isCollectRequest && !isDryRun && requestKey) {
    const existingRecord = findMediaTaskByRequestKey(requestKey)
    if (existingRecord && existingRecord.capability === capability && existingRecord.model === route.modelId) {
      if (existingRecord.accountViewKey) requireTaskAccountView(existingRecord.accountViewKey)
      if (isAmbiguousMediaTask(existingRecord)) {
        throw new OmnimuxError(
          'omnimux-task-ambiguous',
          '原提交结果不明确（可能已在网关受理或扣费），禁止以相同请求标识重复提交，请先核实账单与任务状态',
          {
            details: {
              taskRef: existingRecord.taskRef,
              requestKey,
              ...(existingRecord.idempotencyKey ? { idempotencyKey: existingRecord.idempotencyKey } : {}),
            },
          },
        )
      }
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
      if (existingRecord.status === 'failed' && (existingRecord.upstreamTaskId || existingRecord.artifact?.sourceUrl)) {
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
        if (isAmbiguousMediaTask(concurrentRecord)) {
          throw new OmnimuxError(
            'omnimux-task-ambiguous',
            '原提交结果不明确（可能已在网关受理或扣费），禁止以相同请求标识重复提交',
            { details: { taskRef: concurrentRecord.taskRef, requestKey } },
          )
        }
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
        emo_control_method: input.emo_control_method ?? input.emoControlMethod,
        emo_happy: input.emo_happy ?? input.emoHappy,
        emo_sad: input.emo_sad ?? input.emoSad,
        emo_angry: input.emo_angry ?? input.emoAngry,
        aspectRatio: input.aspectRatio,
        resolution: input.resolution,
        resolutionLimit: input.resolutionLimit,
        fps: input.fps,
        bitrateLevel: input.bitrateLevel,
        bitrate: input.bitrate,
        scene: input.scene,
        enhanceStyle: input.enhanceStyle,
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
        guardPlan = assertGuardSubmit(guardRequest, {
          index: runtimeContractIndex.index,
          seam,
          capability,
          outputType: capability === 'video' || capability === 'image' || capability === 'audio' ? capability : undefined,
          requireListed: input.requireListed,
          snapshot: runtimeContractIndex.snapshot,
          deferVisualPrompt,
        })
      } catch (guardError) {
        throw enrichFailure(guardError, { group: guardRequest.group })
      }
    }

    const gatewayProtocol = guardPlan.operation?.gatewayProtocol
    const managedVideo = capability === 'video' && !isByok
      && guardPlan.model?.effectiveVideoVersion !== undefined
    const taskPath = taskPathFor(capability, route.modelId, gatewayProtocol, guardPlan.model?.endpoints)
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

    const maxPointsRaw = input.maxPoints !== undefined ? input.maxPoints : input.max_points
    const allowUnknownCost = input.allowUnknownCost === true || input.allow_unknown_cost === true
    const costQuote = evaluateMediaCostGuard({
      capability,
      route,
      guardPlan,
      input,
      snapshot: runtimeContractIndex.snapshot,
    })
    if (maxPointsRaw !== undefined && maxPointsRaw !== null) {
      if (typeof maxPointsRaw !== 'number' || !Number.isFinite(maxPointsRaw) || maxPointsRaw < 0) {
        throw new OmnimuxError('omnimux-invalid-request', 'max_points 必须为非负有限数字', {
          details: { maxPoints: maxPointsRaw },
        })
      }
    }
    if (isDryRun) {
      const withinBudget = maxPointsRaw === undefined || maxPointsRaw === null
        ? undefined
        : (costQuote.priceStatus === 'quoted'
          ? (costQuote.pointsEstimate ?? 0) <= maxPointsRaw
          : (costQuote.priceStatus === 'byok' ? true : allowUnknownCost))
      return {
        mode: 'dry_run',
        charged: false,
        capability,
        model: route.modelId,
        group: costQuote.wireGroup ?? route.group ?? null,
        provider: route.providerId,
        operation: guardPlan?.operationId ?? input.operation ?? null,
        dest: input.dest,
        quote: costQuote,
        ...(maxPointsRaw !== undefined && maxPointsRaw !== null ? { maxPoints: maxPointsRaw, withinBudget } : {}),
      }
    }
    assertMediaBudget({
      quote: costQuote,
      maxPoints: maxPointsRaw,
      allowUnknownCost,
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
        route: { ...route, modelId: guardPlan.modelId }, guardPlan, payload: speechPayload, apiKey: auth.apiKey,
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
    const idempotencyKey = deriveMediaIdempotencyKey({
      requestKey,
      capability,
      model: route.modelId,
      operation: guardPlan?.operationId ?? input.operation,
      payload: mappedInput,
    })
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
      idempotencyKey,
      credentialRef: route.apiKeyEnv,
      ...(managedVideo && plannedCatalog.accountViewKey ? { accountViewKey: plannedCatalog.accountViewKey } : {}),
    })
    saveMediaTaskRecord(pendingTaskRecord)

    // Canvas visual prompts can be checked by the selected endpoint. Other
    // official requests use their validated operation-specific wire fields.
    const promptRequired = isByok && !deferVisualPrompt
    const { result, acceptedRoute } = await dispatchMediaCandidates({
      capability,
      route,
      input,
      auth,
      pendingTaskRecord,
      requestKey,
      guardPlan,
      guardRequest,
      finalInput,
      taskPath,
      gatewayProtocol,
      managedVideo,
      isByok,
      runtimeContractIndex,
      seam,
      deferVisualPrompt,
      wait,
      promptRequired,
      enrichFailure,
      maxPoints: maxPointsRaw,
      allowUnknownCost,
      snapshot: runtimeContractIndex.snapshot,
    })

    if (!guardPlan?.byok) {
      assertGuardOutput(guardPlan, result, { capability })
    }

    const urls = [...new Set(
      result.outputs
        .filter((item) => item.type === capability && typeof item.url === 'string' && item.url.trim())
        .map((item) => item.url.trim()),
    )]
    const url = urls[0]
    const submittedId = result.taskId ?? null
    if (url) {
      updateMediaTaskRecord(pendingTaskRecord.taskRef, {
        status: 'submitted', artifact: { sourceUrl: url }, wireModel: acceptedRoute.modelId, group: acceptedRoute.group,
      })
    }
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
      taskRef: pendingTaskRecord.taskRef,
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
    return { mode: 'live', taskId: submittedId, url, urls, dest: input.dest, taskRef: pendingTaskRecord.taskRef }
  } catch (submitError) {
    // 提交链路任何失败都要把占位记录标为 failed：否则账本永远停在 submitting，
    // 前端刷新续传时会误判为“已中断”（#3011）
    persistSubmitFailure(pendingTaskRecord, submitError)
    throw submitError
  } finally {
    taskLock?.release()
  }
}
