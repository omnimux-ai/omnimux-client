import { existsSync } from 'node:fs'
import { assertCapabilityEnabled, isMediaEnabled, isToolEnabled } from '../gate/guard.js'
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
function resolveRequestedModel(requested, exec, sessionModel) {
  if (typeof requested === 'string') {
    // A blank string is "the caller sent nothing usable", not a model named "".
    if (requested.trim()) return requested
  } else if (requested !== undefined && requested !== null) {
    // A non-string is not a model id this layer can judge; pass it through so
    // the routing layer reports it rather than silently substituting a pin.
    return requested
  }
  const pinned = sessionModel?.get?.(exec?.agent?.session?.id)
  return pinned?.modelId || requested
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
        credentials: ctx.get?.('credentials'),
        ffmpegResolver: opts.ffmpegResolver ?? ctx.get?.('ffmpegResolver'),
        runtimeSettings: current,
        requireListed: plan.requireListed,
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
    ? 'Absolute file path for the mp4'
    : kind === 'audio'
      ? 'Absolute file path for the audio'
      : 'Absolute file path for the image'

  const operationDescription = kind === 'video'
    ? 'Contract operation id (e.g. text_to_video, first_frame, first_last_frame, video_multi_ref, digital_human). Required when the model has multiple listed ops or inputs are ambiguous; optional when uniquely inferable.'
    : 'Contract operation id (e.g. text_to_video, first_frame, text_to_image). Required when the model has multiple listed ops or inputs are ambiguous; optional when uniquely inferable.'
  const referencesDescription = kind === 'video'
    ? 'Additional typed media references. For reference-video generation (e.g. operation "video_multi_ref"), pass video entries as { type: "video", role: "reference", pathOrUrl } (local file path or URL; local files are hosted automatically). Check the model totalMaxDurationSec limit first and trim overlong clips via video_process(capability="video_trim") before submit.'
    : 'Additional typed media references.'

  ctx.tools.register({
    name: toolName,
    description:
      `Generate one ${kind} to dest. Default waits until the file is on disk (mode live). wait false returns mode submitted plus taskId for asynchronous models; synchronous speech always returns mode live with dest. Pass task_id with dest to poll and download an existing task. Uses OMNIMUX_API_KEY / OMNIMUX_TOKEN.`,
    parameters: objectParams({
      prompt: { type: 'string', description: 'Prompt text. Required only when the selected model operation declares it.' },
      dest: { type: 'string', required: true, description: destHint },
      model: { type: 'string', description: 'Optional model ID. Omit to use the configured default or live gateway recommendation. Call omnimux_models_list to inspect available models and channel groups.' },
      operation: {
        type: 'string',
        description: operationDescription,
      },
      duration: { type: 'number' },
      image: { type: 'string', description: 'Reference image URL or data URI' },
      image_tail: { type: 'string', description: 'Last-frame image URL or data URI for compatible video operations.' },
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
      audioTrack: {
        type: 'object',
        properties: {
          type: { type: 'string' },
          role: { type: 'string' },
          pathOrUrl: { type: 'string' },
        },
        required: ['type', 'pathOrUrl'],
        additionalProperties: false,
        description: 'Typed audio track for compatible video operations.',
      },
      aspectRatio: { type: 'string', description: 'Requested aspect ratio for compatible media operations.' },
      resolution: { type: 'string', description: 'Requested resolution for compatible media operations.' },
      ...(kind === 'image' ? {
        size: { type: 'string', description: 'Requested image size tier when declared by the model contract.' },
        quality: { type: 'string', description: 'Requested image quality tier when declared by the model contract.' },
        n: { type: 'number', description: 'Requested number of generated images when supported by the model.' },
        version: { type: 'string', description: 'Requested model variant version when declared (e.g. flare, sunburst).' },
        complexity: { type: 'string', description: 'Requested reasoning/detail complexity tier when declared.' },
        background: { type: 'string', description: 'Requested background style when declared (e.g. opaque, transparent).' },
      } : {}),
      sound: { type: 'boolean', description: 'Generate synchronized sound when the model supports it.' },
      seed: { type: 'number', description: 'Generation seed when supported by the model.' },
      watermark: { type: 'boolean', description: 'Watermark switch when supported by the model.' },
      outputFormat: { type: 'string', description: 'Output container such as mp4 or mov.' },
      referenceTaskType: { type: 'string', description: 'Explicit APIMart reference/edit/extend task type.' },
      generationType: { type: 'string', description: 'Explicit APIMart frame/reference generation type.' },
      returnLastFrame: { type: 'boolean', description: 'Return the generated final frame when supported.' },
      webSearch: { type: 'boolean', description: 'Enable the documented web_search tool.' },
      nsfwCheck: { type: 'boolean', description: 'Enable APIMart request moderation when supported.' },
      fileUrl: { type: 'string', description: 'Public document URL for document_to_video.' },
      linkUrl: { type: 'string', description: 'Public login-free page URL for webpage_to_video.' },
      speech: { type: 'string', description: 'Talking-head / spoken text. Optional.' },
      audio: { type: 'string', description: 'Reference audio URL. Optional.' },
      voice: { type: 'string', description: 'Voice ID from the selected model contract; omitted uses its default voice.' },
      strategy: {
        type: 'string',
        enum: ['auto', 'stability_first', 'cost_first'],
        description: 'Routing strategy: auto (balanced default), stability_first (highest 24h stability SLA), cost_first (lowest points cost).',
      },
      group: {
        type: 'string',
        description: 'Channel group from the current model catalog. Choose a group if the model has no usable default line.',
      },
      allowed_groups: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional list of allowed channel groups to filter the candidate pool.',
      },
      ...(kind === 'audio' ? { format: { type: 'string', description: 'Speech audio format: mp3, wav or pcm. Default mp3.' } } : {}),
      style: { type: 'string', description: 'Music/audio style prompt. Optional.' },
      instrumental: { type: 'boolean', description: 'Instrumental only music generation. Optional.' },
      speed: { type: 'number', description: 'Speech speed multiplier. Optional.' },
      wait: { type: 'boolean', description: 'If false, return after submit. Default true.' },
      dry_run: { type: 'boolean', description: 'When true, validate parameters and derive estimated points without charging or sending upstream requests.' },
      max_points: { type: 'number', description: 'Optional hard ceiling on estimated points. Submission is rejected before sending if estimated points exceed this limit.' },
      allow_unknown_cost: { type: 'boolean', description: 'Allow submission with max_points even when the gateway pricing snapshot has no single numeric estimate.' },
      request_key: { type: 'string', description: 'Optional idempotency key for deduplicating retries of the same intent.' },
      task_id: { type: 'string', description: 'Resume poll and download; skips submit and initial asset guard' },
      task_ref: { type: 'string', description: 'Opaque task reference issued by the hub on submit; resumes poll and download.' },
    }),
    output: jsonOut,
    async execute(args, exec) {
      try {
        assertCapabilityEnabled(gate, toolName, 'tool')
        return await api.execute({
          prompt: args.prompt,
          dest: args.dest,
          model: resolveRequestedModel(args.model, exec, sessionModel),
          operation: args.operation,
          duration: args.duration,
          image: args.image,
          image_tail: args.image_tail,
          references: args.references,
          audioTrack: args.audioTrack,
          aspectRatio: args.aspectRatio,
          resolution: args.resolution,
          ...(kind === 'image' ? {
            size: args.size,
            quality: args.quality,
            n: args.n,
            version: args.version,
            complexity: args.complexity,
            background: args.background,
          } : {}),
          sound: args.sound,
          seed: args.seed,
          watermark: args.watermark,
          outputFormat: args.outputFormat,
          referenceTaskType: args.referenceTaskType,
          generationType: args.generationType,
          returnLastFrame: args.returnLastFrame,
          webSearch: args.webSearch,
          nsfwCheck: args.nsfwCheck,
          fileUrl: args.fileUrl,
          linkUrl: args.linkUrl,
          speech: args.speech,
          audio: args.audio,
          voice: args.voice,
          speed: args.speed,
          strategy: args.strategy,
          group: args.group,
          allowedGroups: args.allowed_groups,
          ...(kind === 'audio' ? { format: args.format, style: args.style, instrumental: args.instrumental } : {}),
          wait: args.wait,
          dryRun: args.dry_run,
          maxPoints: args.max_points,
          allowUnknownCost: args.allow_unknown_cost,
          requestKey: args.request_key,
          taskId: args.task_id,
          taskRef: args.task_ref,
          signal: exec?.signal,
        })
      } catch (error) {
        if (error instanceof OmnimuxError) throw error
        return rethrow(error)
      }
    },
  })
}
