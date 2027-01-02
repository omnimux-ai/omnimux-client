import { existsSync } from 'node:fs'
import { resolveCurrentSnapshot } from '../catalog/cloud/current.js'
import { parseModelAndGroup } from '../catalog/serving/channel-groups.js'
import { assertCapabilityEnabled, isMediaEnabled, isToolEnabled } from '../gate/guard.js'
import { findMediaModel } from './catalog.js'
import { OmnimuxError } from './errors.js'
import { resolveExecutionPlan } from './execution-plan.js'
import { readScenarioSettings } from '../settings/runtime-mode.js'
import { findMediaTaskByRequestKey } from './task-store.js'
import { objectParams, rethrow } from '../tools/schema.js'

/**
 * The model a submit actually routes on.
 *
 * An explicit `model` always wins: the caller is the one who knows what the
 * user asked for in this turn. Only when the caller passes none does the
 * session's pin fill in — that pin is the composer picker's choice, which
 * previously no generation path could see.
 *
 * @param {unknown} requested
 * @param {{ agent?: { session?: { id?: string } } }} [exec]
 * @returns {unknown}
 */
const MEDIA_KINDS = ['image', 'video', 'audio']

function isCrossKindSessionPin(kind, modelId) {
  const { modelId: baseId } = parseModelAndGroup(modelId)
  if (!baseId) return false
  const snapshot = resolveCurrentSnapshot().snapshot
  if (findMediaModel(kind, baseId, snapshot)) return false
  return MEDIA_KINDS.some((other) => other !== kind && Boolean(findMediaModel(other, baseId, snapshot)))
}

function resolveRequestedModel(requested, exec, sessionModel, kind) {
  if (typeof requested === 'string') {
    // A blank string is "the caller sent nothing usable", not a model named "".
    if (requested.trim()) return requested
  } else if (requested !== undefined && requested !== null) {
    // A non-string is not a model id this layer can judge; pass it through so
    // the routing layer reports it rather than silently substituting a pin.
    return requested
  }
  const pinned = sessionModel?.get?.(exec?.agent?.session?.id)
  if (!pinned?.modelId) return requested
  if (kind && isCrossKindSessionPin(kind, pinned.modelId)) return requested
  return pinned.modelId
}

/**
 * @param {{
 *   tools: { register: (tool: object) => unknown },
 *   provide?: (name: string, value: unknown) => void,
 *   get?: (name: string) => unknown,
 * }} ctx
 * @param {{
 *   kind: 'video' | 'image' | 'audio',
 *   execute: (req: object) => Promise<unknown>,
 *   media: unknown,
 *   gate?: object,
 *   hub?: { gate?: object },
 *   store?: { resolve: () => Promise<string | undefined> },
 *   sessionModel?: { get: (sessionId?: unknown) => ({ modelId: string } | null) },
 *   jsonOut: object,
 * }} opts
 */
export function mountMedia(ctx, opts) {
  const { kind, execute, media, jsonOut, store, sessionModel } = opts
  const gate = opts.gate ?? opts.hub?.gate ?? ctx.get?.('gate')

  const api = {
    /** Look up an already accepted intent without submitting or exposing route/credentials. */
    findAccepted(requestKey) {
      if (typeof requestKey !== 'string' || !requestKey.trim()) return null
      const record = findMediaTaskByRequestKey(requestKey)
      if (!record || record.capability !== kind || !record.upstreamTaskId && !record.artifact?.sourceUrl && !(record.status==='ready'&&record.artifact?.cachePath&&existsSync(record.artifact.cachePath))) return null
      return { taskRef: record.taskRef, status: record.status }
    },
    /**
     * @param {{ prompt?: string, dest: string, duration?: number, image?: string, taskId?: string, wait?: boolean, signal?: AbortSignal, [key: string]: unknown }} req
     */
    execute(req) {
      assertCapabilityEnabled(gate, kind, 'media')
      const scenarioSettings = readScenarioSettings(ctx.get?.('settings'))
      const current = Object.assign({}, scenarioSettings, { referenceStorage: opts.readReferenceStorageConfig?.() ?? scenarioSettings?.referenceStorage })
      // 放行/渠道判定唯一拥有者：resolveExecutionPlan（见 media/execution-plan.js）。
      // 本处只做能力门禁 + 调用判定；execute 消费 RouteDecision.finalReq 不再重复判定。
      const plan = resolveExecutionPlan({ kind, req, current, media })
      return execute({
        ...plan.finalReq,
        media,
        store: opts.store,
        credentials: opts.getCredentials?.() ?? ctx.get?.('credentials'),
        ...(opts.resolveOfficialApiKey ? { resolveOfficialApiKey: opts.resolveOfficialApiKey } : {}),
        ffmpegResolver: opts.ffmpegResolver ?? ctx.get?.('ffmpegResolver'),
        mediaResolver: req?.mediaResolver ?? opts.mediaResolver ?? ctx.get?.('mediaResolver'),
        runtimeSettings: current,
        requireListed: plan.requireListed,
        ...(plan.catalogView ? { catalogView: plan.catalogView } : {}),
        ...(plan.snapshot !== undefined ? { snapshot: plan.snapshot } : {}),
      })
    },
  }

  if (isMediaEnabled(gate, kind) && typeof ctx.provide === 'function') {
    ctx.provide(`${kind}Generate`, api)
  }

  const toolName = `omnimux_${kind}_submit`
  if (!isToolEnabled(gate, toolName)) {
    return
  }

  const destHint = kind === 'video'
    ? 'Absolute output mp4 path'
    : kind === 'audio'
      ? 'Absolute output audio path'
      : 'Absolute output image path'

  const toolDescription = kind === 'audio'
    ? 'Synthesize speech, voiceover, or music audio files to dest (sync speech returns immediately; async music polls task_id). Not for images or video.'
    : kind === 'video'
      ? 'Render MP4 video clips (text-to-video, first/last frame, multi-ref, lip-sync) to dest; wait=false returns taskId (pass as task_id to poll). Not for still images or standalone audio.'
      : 'Create or edit still PNG/JPEG/WebP images (text-to-image, image-to-image) saved to dest; wait=false returns taskId (pass as task_id to resume). Not for video clips or audio.'

  const operationDescription = kind === 'video'
    ? 'Operation id (e.g. text_to_video, first_frame, first_last_frame, video_multi_ref, digital_human); required if ambiguous.'
    : kind === 'image'
      ? 'Operation id (e.g. text_to_image, image_to_image, multi_reference); required if ambiguous.'
      : 'Operation id (e.g. text_to_speech, text_to_music); required if ambiguous.'
  const referencesDescription = kind === 'video'
    ? 'Typed media refs; for video_multi_ref use { type: "video", role: "reference", pathOrUrl }, checking totalMaxDurationSec and trimming via video_process(capability="video_trim") first.'
    : 'Additional typed media references.'

  const mediaFields = kind === 'image'
    ? {
        image: { type: 'string', description: 'Reference image URL or data URI' },
        aspectRatio: { type: 'string', description: 'Output aspect ratio' },
        resolution: { type: 'string', description: 'Output resolution tier' },
        size: { type: 'string', description: 'Image size tier' },
        quality: { type: 'string', description: 'Image quality tier' },
        n: { type: 'number', description: 'Image count' },
        version: { type: 'string', description: 'Model variant (e.g. flare, sunburst)' },
        complexity: { type: 'string', description: 'Detail complexity tier' },
        background: { type: 'string', description: 'Background style (e.g. opaque, transparent)' },
        outputFormat: { type: 'string', description: 'Output image format' },
        webSearch: { type: 'boolean', description: 'Enable web_search when supported' },
        nsfwCheck: { type: 'boolean', description: 'Enable content moderation' },
      }
    : kind === 'video'
      ? {
          duration: { type: 'number' },
          image: { type: 'string', description: 'First/reference image URL or data URI' },
          image_tail: { type: 'string', description: 'Last-frame image URL or data URI' },
          audioTrack: {
            type: 'object',
            properties: {
              type: { type: 'string' },
              role: { type: 'string' },
              pathOrUrl: { type: 'string' },
            },
            required: ['type', 'pathOrUrl'],
            additionalProperties: false,
            description: 'Audio track reference',
          },
          aspectRatio: { type: 'string', description: 'Output aspect ratio' },
          resolution: { type: 'string', description: 'Output resolution tier' },
          sound: { type: 'boolean', description: 'Generate synchronized sound' },
          outputFormat: { type: 'string', description: 'Output container (e.g. mp4, mov)' },
          referenceTaskType: { type: 'string', description: 'Reference/edit/extend video task type' },
          generationType: { type: 'string', description: 'Frame/reference generation type' },
          returnLastFrame: { type: 'boolean', description: 'Return generated final frame' },
          webSearch: { type: 'boolean', description: 'Enable web_search when supported' },
          nsfwCheck: { type: 'boolean', description: 'Enable content moderation' },
          fileUrl: { type: 'string', description: 'Document URL for document_to_video' },
          linkUrl: { type: 'string', description: 'Page URL for webpage_to_video' },
          speech: { type: 'string', description: 'Spoken text for talking-head' },
          audio: { type: 'string', description: 'Reference audio URL' },
          voice: { type: 'string', description: 'Contract voice ID' },
        }
      : {
          duration: { type: 'number' },
          speech: { type: 'string', description: 'Spoken text' },
          audio: { type: 'string', description: 'Reference audio URL' },
          voice: { type: 'string', description: 'Contract voice ID' },
          format: { type: 'string', description: 'Audio format: mp3, wav, pcm (default mp3)' },
          style: { type: 'string', description: 'Music/audio style prompt' },
          instrumental: { type: 'boolean', description: 'Instrumental only' },
          speed: { type: 'number', description: 'Speech speed multiplier' },
        }

  ctx.tools.register({
    name: toolName,
    description: toolDescription,
    parameters: objectParams({
      prompt: { type: 'string', description: 'Prompt text when operation requires it' },
      dest: { type: 'string', required: true, description: destHint },
      model: { type: 'string', description: 'Model ID; omit for default. See omnimux_models_list.' },
      operation: {
        type: 'string',
        description: operationDescription,
      },
      references: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            type: { type: 'string' },
            role: { type: 'string' },
            targetSlot: { type: 'string' },
            pathOrUrl: { type: 'string' },
          },
          required: ['type', 'pathOrUrl'],
          additionalProperties: false,
        },
        description: referencesDescription,
      },
      ...mediaFields,
      seed: { type: 'number', description: 'Generation seed' },
      watermark: { type: 'boolean', description: 'Watermark toggle' },
      strategy: {
        type: 'string',
        enum: ['auto', 'stability_first', 'cost_first'],
        description: 'Routing strategy',
      },
      group: {
        type: 'string',
        description: 'Channel group from model catalog',
      },
      allowed_groups: {
        type: 'array',
        items: { type: 'string' },
        description: 'Allowed channel group filter',
      },
      wait: { type: 'boolean', description: 'Wait for completion (default true)' },
      dry_run: { type: 'boolean', description: 'Validate and quote points without charging or submitting' },
      max_points: { type: 'number', description: 'Reject if estimated points exceed limit' },
      allow_unknown_cost: { type: 'boolean', description: 'Allow max_points when estimate is unavailable' },
      request_key: { type: 'string', description: 'Idempotency key' },
      task_id: { type: 'string', description: 'Existing task ID to resume polling' },
      task_ref: { type: 'string', description: 'Opaque task ref to resume polling' },
    }),
    output: jsonOut,
    async execute(args, exec) {
      try {
        assertCapabilityEnabled(gate, toolName, 'tool')
        const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
        return await api.execute({
          prompt: safeArgs.prompt,
          dest: safeArgs.dest,
          model: resolveRequestedModel(safeArgs.model, exec, sessionModel, kind),
          operation: safeArgs.operation,
          duration: safeArgs.duration,
          image: safeArgs.image,
          image_tail: safeArgs.image_tail,
          references: safeArgs.references,
          audioTrack: safeArgs.audioTrack,
          aspectRatio: safeArgs.aspectRatio,
          resolution: safeArgs.resolution,
          ...(kind === 'image' ? {
            size: safeArgs.size,
            quality: safeArgs.quality,
            n: safeArgs.n,
            version: safeArgs.version,
            complexity: safeArgs.complexity,
            background: safeArgs.background,
          } : {}),
          sound: safeArgs.sound,
          seed: safeArgs.seed,
          watermark: safeArgs.watermark,
          outputFormat: safeArgs.outputFormat,
          referenceTaskType: safeArgs.referenceTaskType,
          generationType: safeArgs.generationType,
          returnLastFrame: safeArgs.returnLastFrame,
          webSearch: safeArgs.webSearch,
          nsfwCheck: safeArgs.nsfwCheck,
          fileUrl: safeArgs.fileUrl,
          linkUrl: safeArgs.linkUrl,
          speech: safeArgs.speech,
          audio: safeArgs.audio,
          voice: safeArgs.voice,
          speed: safeArgs.speed,
          strategy: safeArgs.strategy,
          group: safeArgs.group,
          allowedGroups: safeArgs.allowed_groups,
          ...(kind === 'audio' ? { format: safeArgs.format, style: safeArgs.style, instrumental: safeArgs.instrumental } : {}),
          wait: safeArgs.wait,
          dryRun: safeArgs.dry_run,
          maxPoints: safeArgs.max_points,
          allowUnknownCost: safeArgs.allow_unknown_cost,
          requestKey: safeArgs.request_key,
          taskId: safeArgs.task_id,
          taskRef: safeArgs.task_ref,
          mediaResolver: opts.mediaResolver ?? ctx.get?.('mediaResolver'),
          sessionId: exec?.agent?.session?.id,
          signal: exec?.signal,
        })
      } catch (error) {
        if (error instanceof OmnimuxError) throw error
        return rethrow(error)
      }
    },
  })
}
