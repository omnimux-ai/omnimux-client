import { parseVideoConfig, Config } from './config.js'
import { VideoError } from './errors.js'
import { sanitizeLosslessJson } from './lossless-json.js'
import { resolveBinAsync, inspectEnvFfmpegPath, readEnvFfmpegPath, normalizeConfiguredPath, killAll } from './engine/ffmpeg.js'
import { createSemaphore } from './engine/queue.js'
import { executeVideoProcess } from './engine/job.js'
import { SLUGS } from './engine/video.js'
import { executeVideoAnalyze } from './understand/analyze.js'
import { executeVideoReversePrompt, IDENTITY_MODES } from './understand/reverse.js'
import { registerVideoSkills } from './understand/skills.js'
import { readSeat } from './host-seat.js'

export const name = 'omnimux-video'
export const inject = ['tools']
export { Config }

/**
 * Compile a flat field table into a JSON Schema object. Raw `register`
 * does not run defineTool, so the wire schema must already be type:object.
 * `additionalProperties` defaults to false (OmniMux plugin convention); the
 * `input` field of video_process opts into `true` because each capability
 * carries its own field set (11 different shapes, not one flattened table).
 *
 * @param {Record<string, Record<string, unknown> & { required?: boolean }>} fields
 * @param {{ additionalProperties?: boolean }} [opts]
 */
function objectParams(fields, { additionalProperties = false } = {}) {
  /** @type {Record<string, unknown>} */
  const properties = {}
  const required = []
  for (const [key, spec] of Object.entries(fields)) {
    const { required: isRequired, ...rest } = spec
    properties[key] = rest
    if (isRequired) required.push(key)
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties,
  }
}

const jsonOut = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

const PROCESS_DESCRIPTION =
  'Local ffmpeg video processing. capability selects one of 12 operations; input carries that capability\'s fields; dest is the output file (single) or directory (multi). ' +
  'Input values are local absolute paths or http(s) URLs. Multi-source work (2+ clips/images) → video_merge / video_export / slideshow_export. ' +
  'Burning subtitles → video_export with input.subtitles. Probing a file → media_metadata. Depth map video → video_depth. ' +
  'For content understanding (五维拆解 / I2V reverse prompt) use video_analyze or video_reverse_prompt — not this tool. ' +
  'Throws on failure (ffmpeg-missing / video-invalid-input / video-ffmpeg-failed / video-incompatible-streams / video-canceled / video-timeout / video-<capability>-failed).'

const DEPTH_DESCRIPTION =
  'Generate a grayscale monocular depth-map video (Depth Anything V2 Small ONNX). ' +
  'mode defaults to fast (int8 quantized model + long-edge 384, ~5x faster); mode=quality uses float32 + 518. ' +
  'Default convention: near=white, far=black. Optional invert / side-by-side preview. Keeps original audio by default. ' +
  'Uses local onnxruntime (CoreML/CUDA/CPU); picks an explicit python config, then any local python3.x that can import numpy/cv2/onnxruntime, then a uv-managed python (the desktop app ships uv, so no user-installed Python is required). Explicit config never falls back. Fails fast with `video-depth-deps-missing` plus an install/uv hint when none works. ' +
  'Not a style-transfer / anime stylize tool.'

const ANALYZE_DESCRIPTION =
  'Understand a local short video into a structured five-dimension breakdown (goal/hook/impact/narrative/visual/replication plus a shot array). ' +
  'Runs the bundled `video-analyze` Skill through hub headlessSkill with a strict JSON Schema, so the result carries machine-readable `data`. ' +
  'Pass an absolute video path; optional dest also writes the legacy markdown report rendered from the validated JSON. Not a ffmpeg cut/merge tool.'

const REVERSE_DESCRIPTION =
  'Reverse a local reference video into an I2V-friendly generation prompt as structured JSON (prompt, appendix, beats, counts, assumptions). ' +
  'Runs the bundled `video-reverse-prompt` Skill through hub headlessSkill with a strict JSON Schema. ' +
  'Silent/no-talking hard constraints. identityMode A=lock参考图 / B=匿名 / C=只复刻结构. ' +
  'Optional dest/appendix_dest keep writing the legacy plain-text prompt and appendix. Does not call videoGenerate.'

/**
 * Probe FFmpeg on first execution and share the asynchronous probe among callers.
 * Retry on a later request if the binaries were missing.
 * @param {ReturnType<typeof parseVideoConfig>} videoConfig
 * @param {{ getFfmpegResolver?: () => any, explicitFfmpegPath?: string }} [options]
 */
export function createVideoProcessApi(videoConfig, options = {}) {
  let bin
  let lastConfiguredPath
  let probeInFlight = null
  let disposed = false
  const unloadController = new AbortController()
  const procs = new Set()
  const acquire = createSemaphore(videoConfig.video.maxConcurrent)
  const getFfmpegResolver = options.getFfmpegResolver
  const explicitFfmpegPath = typeof options.explicitFfmpegPath === 'string' ? options.explicitFfmpegPath.trim() : ''

  const raceWithSignals = (promise, reqSignal) => {
    const signals = [unloadController.signal, reqSignal].filter(Boolean)
    for (const sig of signals) {
      if (sig.aborted) {
        return Promise.reject(
          new VideoError('video-canceled', disposed ? 'omnimux-video plugin unloaded' : 'video process canceled'),
        )
      }
    }
    return new Promise((resolve, reject) => {
      const handlers = []
      const cleanup = () => {
        for (const [sig, fn] of handlers) {
          if (typeof sig.removeEventListener === 'function') {
            sig.removeEventListener('abort', fn)
          }
        }
      }
      for (const sig of signals) {
        if (typeof sig.addEventListener === 'function') {
          const onAbort = () => {
            cleanup()
            reject(new VideoError('video-canceled', disposed ? 'omnimux-video plugin unloaded' : 'video process canceled'))
          }
          sig.addEventListener('abort', onAbort, { once: true })
          handlers.push([sig, onAbort])
        }
      }
      promise.then(
        (val) => {
          cleanup()
          resolve(val)
        },
        (err) => {
          cleanup()
          reject(err)
        },
      )
    })
  }

  const linkExecutionSignal = (reqSignal) => {
    const controller = new AbortController()
    const cleanups = []
    const cleanup = () => {
      while (cleanups.length > 0) {
        cleanups.pop()()
      }
    }
    const abort = () => {
      if (!controller.signal.aborted) {
        controller.abort()
      }
      cleanup()
    }
    if (disposed || unloadController.signal.aborted || reqSignal?.aborted) {
      controller.abort()
      return { signal: controller.signal, cleanup }
    }
    for (const sig of [unloadController.signal, reqSignal].filter(Boolean)) {
      if (typeof sig.addEventListener === 'function') {
        sig.addEventListener('abort', abort, { once: true })
        cleanups.push(() => {
          if (typeof sig.removeEventListener === 'function') {
            sig.removeEventListener('abort', abort)
          }
        })
      }
    }
    return { signal: controller.signal, cleanup }
  }

  const processApi = {
    /**
     * @param {{ capability: string, input: object, dest?: string, signal?: AbortSignal }} req
     */
    async execute(req) {
      if (disposed || req?.signal?.aborted) {
        throw new VideoError('video-canceled', disposed ? 'omnimux-video plugin unloaded' : 'video process canceled')
      }
      const resolver = typeof getFfmpegResolver === 'function' ? getFfmpegResolver() : undefined
      let resolvedBin
      if (resolver && typeof resolver.resolveAsync === 'function') {
        resolvedBin = await resolver.resolveAsync({
          ...(explicitFfmpegPath ? { ffmpegPath: explicitFfmpegPath } : {}),
          procs,
          signal: unloadController.signal,
        })
        if (disposed || req?.signal?.aborted) {
          throw new VideoError('video-canceled', disposed ? 'omnimux-video plugin unloaded' : 'video process canceled')
        }
        bin = resolvedBin
      } else {
        const rawExplicit = explicitFfmpegPath
        const cleanExplicit = normalizeConfiguredPath(rawExplicit)
        const inspectedEnv = inspectEnvFfmpegPath()
        const invalidHigher = (rawExplicit && !cleanExplicit) || (!rawExplicit && inspectedEnv.present && !inspectedEnv.valid)
        const currentConfiguredPath = invalidHigher
          ? `__invalid__:${rawExplicit || inspectedEnv.envKey}`
          : (cleanExplicit || readEnvFfmpegPath() || videoConfig.video.ffmpegPath || '')
        if (!bin || bin.missing || lastConfiguredPath !== currentConfiguredPath) {
          if (!probeInFlight || lastConfiguredPath !== currentConfiguredPath) {
            const targetPath = currentConfiguredPath
            const currentProbe = (invalidHigher
              ? Promise.resolve({ ffmpeg: '', ffprobe: '', version: null, missing: true })
              : resolveBinAsync({
                ...videoConfig.video,
                ffmpegPath: targetPath,
                procs,
                signal: unloadController.signal,
              }))
              .then((next) => {
                if (!disposed && !unloadController.signal.aborted) {
                  bin = next
                  lastConfiguredPath = targetPath
                }
                return next
              })
              .finally(() => {
                if (probeInFlight === currentProbe) {
                  probeInFlight = null
                }
              })
            probeInFlight = currentProbe
          }
          await raceWithSignals(probeInFlight, req?.signal)
          if (disposed || req?.signal?.aborted) {
            throw new VideoError('video-canceled', disposed ? 'omnimux-video plugin unloaded' : 'video process canceled')
          }
        }
      }
      const linked = linkExecutionSignal(req?.signal)
      if (linked.signal.aborted) {
        linked.cleanup()
        throw new VideoError('video-canceled', disposed ? 'omnimux-video plugin unloaded' : 'video process canceled')
      }
      try {
        return await executeVideoProcess({ ...req, signal: linked.signal, bin, acquire, procs, videoConfig })
      } catch (error) {
        if (disposed && (!(error instanceof VideoError) || error.code === 'video-canceled')) {
          throw new VideoError('video-canceled', 'omnimux-video plugin unloaded')
        }
        throw error
      } finally {
        linked.cleanup()
      }
    },
  }

  const dispose = () => {
    disposed = true
    if (!unloadController.signal.aborted) {
      unloadController.abort()
    }
    killAll(procs)
  }

  return { processApi, procs, dispose }
}

/**
 * @param {{
 *   tools: { register: (tool: object) => unknown },
 *   provide?: (name: string, value: unknown) => void,
 *   get?: (name: string) => unknown,
 *   effect?: (factory: () => () => void, label?: string) => unknown,
 * }} ctx
 * @param {unknown} [config]
 */
export function apply(ctx, config = {}) {
  const videoConfig = parseVideoConfig(config)
  const rawVideo = config && typeof config === 'object' && !Array.isArray(config) && config.video && typeof config.video === 'object'
    ? config.video
    : null
  const explicitFfmpegPath = typeof rawVideo?.ffmpegPath === 'string' ? rawVideo.ffmpegPath.trim() : ''
  const { processApi, dispose } = createVideoProcessApi(videoConfig, {
    getFfmpegResolver: () => (typeof ctx.get === 'function' ? ctx.get('ffmpegResolver') : undefined),
    explicitFfmpegPath,
  })
  ctx.provide('videoProcess', processApi)

  // Unload: kill every tracked ffmpeg/ffprobe child and abort active probes.
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => dispose, 'omnimux-video.procs')
  }

  ctx.tools.register({
    name: 'video_process',
    description: PROCESS_DESCRIPTION,
    parameters: objectParams({
      capability: {
        type: 'string',
        enum: SLUGS,
        required: true,
        description: 'Which video operation to run: ' + SLUGS.join(', '),
      },
      input: {
        type: 'object',
        required: true,
        additionalProperties: true,
        description:
          'Capability-specific fields (values = local absolute paths or http(s) URLs). ' +
          'media_metadata: { mediaUrl }. video_trim: { videoUrl, startSeconds?, durationSeconds?|endSeconds?, keepAudio?, precise? }. ' +
          'video_merge: { videoUrls[], keepAudio? }. video_split: { videoUrl, segments:[{startSeconds?, durationSeconds?|endSeconds?}] }. ' +
          'audio_extract: { videoUrl, startSeconds?, durationSeconds?, outputFormat?, audioBitrate? }. ' +
          'audio_prepare: { audioUrl, durationSeconds?, outputFormat?, audioBitrate?, sampleRate?, channels? }. ' +
          'video_thumbnail_extract: { videoUrl, timeSeconds?, width?, height?, maxEdge?, fit? }. ' +
          'video_inline_analysis_prepare: { videoUrl, maxRequestBytes?, maxSourceBytes?, preserveTimeline?, keepAudio? } (explicit preserveTimeline verifies full duration; keepAudio retains optional AAC audio; budget failure rejects). ' +
          'video_scene_detect: { videoUrl, threshold?, extractFrames? }. ' +
          'slideshow_export: { imageUrls[], durationPerImage?, aspectRatio?, resolution?, transitionType?, frameRate?, audioUrl?, audioVolume? }. ' +
          'video_export: { clips:[{url,type?,duration?,start?,volume?}], resolution?, aspectRatio?, width?, height?, frameRate?, subtitles?, timeline? }. ' +
          'video_depth: { videoUrl, mode?: fast|quality, maxEdge?, invert?, sideBySide?, keepAudio?, startSeconds?, durationSeconds?, provider?, fps? }.',
      },
      dest: {
        type: 'string',
        required: true,
        description:
          'Output file path (single-output capabilities) or directory (multi-output: video_split segments / video_scene_detect frames). media_metadata ignores dest.',
      },
    }, { additionalProperties: false }),
    output: jsonOut,
    async execute(args, exec) {
      return sanitizeLosslessJson(await processApi.execute({
        capability: args.capability,
        input: args.input,
        dest: args.dest,
        signal: exec?.signal,
      }))
    },
  })

  ctx.tools.register({
    name: 'video_depth',
    description: DEPTH_DESCRIPTION,
    parameters: objectParams({
      video: {
        type: 'string',
        required: true,
        description: 'Local absolute path or http(s) URL of the source video.',
      },
      dest: {
        type: 'string',
        required: true,
        description: 'Absolute output .mp4 path for the grayscale depth video.',
      },
      mode: {
        type: 'string',
        enum: ['fast', 'quality'],
        description: 'fast (default) = int8 quantized model + long-edge 384; quality = float32 model + long-edge 518.',
      },
      max_edge: {
        type: 'number',
        description: 'Long-edge resize before inference (overrides the mode default; -1 = mode default, 0 = source rounded to multiples of 14).',
      },
      invert: {
        type: 'boolean',
        description: 'Invert polarity (default false = near white / far black).',
      },
      side_by_side: {
        type: 'boolean',
        description: 'If true, output left=original / right=depth preview.',
      },
      keep_audio: {
        type: 'boolean',
        description: 'Keep original audio track (default true).',
      },
      start_seconds: {
        type: 'number',
        description: 'Optional trim start in seconds.',
      },
      duration_seconds: {
        type: 'number',
        description: 'Optional trim duration in seconds.',
      },
      provider: {
        type: 'string',
        enum: ['auto', 'coreml', 'cuda', 'cpu'],
        description: 'ONNX execution provider preference (default auto).',
      },
      fps: {
        type: 'number',
        description: 'Optional output FPS override.',
      },
    }),
    output: jsonOut,
    async execute(args, exec) {
      return sanitizeLosslessJson(await processApi.execute({
        capability: 'video_depth',
        input: {
          videoUrl: args.video,
          mode: args.mode,
          maxEdge: args.max_edge,
          invert: args.invert,
          sideBySide: args.side_by_side,
          keepAudio: args.keep_audio,
          startSeconds: args.start_seconds,
          durationSeconds: args.duration_seconds,
          provider: args.provider,
          fps: args.fps,
        },
        dest: args.dest,
        signal: exec?.signal,
      }))
    },
  })

  // Hub owns the whole headless pipeline (skill source, model routing, media
  // transport, concurrency, cancel). The seam may be absent in isolated tests.
  registerVideoSkills(ctx)

  /**
   * @returns {{ run: (request: object) => Promise<any> } | undefined}
   */
  const getHeadlessSkill = () => {
    // `headlessSkill` is not in this plugin's `inject`, so the real Host throws
    // on `ctx.headlessSkill` and the `??` fallback would never run. Always read
    // optional seats through `ctx.get`.
    const api = readSeat(ctx, 'headlessSkill')
    if (api && typeof api === 'object' && typeof /** @type {any} */ (api).run === 'function') {
      return /** @type {{ run: (request: object) => Promise<any> }} */ (api)
    }
    return undefined
  }

  const getInspirationLibrary = () => {
    const api = readSeat(ctx, 'inspirationLibrary')
    if (api && typeof api === 'object' && typeof /** @type {any} */ (api).resolveLocalVideo === 'function') {
      return /** @type {{ resolveLocalVideo: (ref: string) => Promise<any> | any }} */ (api)
    }
    return undefined
  }

  const getAssetLibrary = () => {
    const api = readSeat(ctx, 'assetLibrary')
    if (api && typeof api === 'object' && typeof /** @type {any} */ (api).resolveLocalVideo === 'function') {
      return /** @type {{ resolveLocalVideo: (ref: string) => Promise<any> | any }} */ (api)
    }
    return undefined
  }

  ctx.tools.register({
    name: 'video_analyze',
    description: ANALYZE_DESCRIPTION,
    parameters: objectParams({
      video: {
        type: 'string',
        required: true,
        description: 'Absolute local path (.mp4/.webm/.mov), data:video URI, or virtual reference (e.g. @inspiration/insp_xxxx.mp4, @asset/xxxx).',
      },
      dest: {
        type: 'string',
        description: 'Optional absolute path to write the markdown report.',
      },
      model: {
        type: 'string',
        description: `Whitelist model that accepts video (default ${videoConfig.understand.defaultModel}).`,
      },
      max_tokens: {
        type: 'number',
        description: 'Optional output cap. Defaults to Config.understand.maxTokens.',
      },
      notes: {
        type: 'string',
        description: 'Optional extra instructions appended to the user text.',
      },
    }),
    output: jsonOut,
    async execute(args, exec) {
      return sanitizeLosslessJson(await executeVideoAnalyze({
        video: args.video,
        dest: args.dest,
        model: args.model,
        maxTokens: args.max_tokens,
        notes: args.notes,
        signal: exec?.signal,
        headlessSkill: getHeadlessSkill(),
        inspirationLibrary: getInspirationLibrary(),
        assetLibrary: getAssetLibrary(),
        understand: videoConfig.understand,
      }))
    },
  })

  ctx.tools.register({
    name: 'video_reverse_prompt',
    description: REVERSE_DESCRIPTION,
    parameters: objectParams({
      video: {
        type: 'string',
        required: true,
        description: 'Absolute local path (.mp4/.webm/.mov), data:video URI, or virtual reference (e.g. @inspiration/insp_xxxx.mp4, @asset/xxxx).',
      },
      dest: {
        type: 'string',
        description: 'Optional absolute path to write the I2V prompt as plain text.',
      },
      appendix_dest: {
        type: 'string',
        description: 'Optional absolute path to write the appendix as plain text when present.',
      },
      identity_mode: {
        type: 'string',
        enum: ['A', 'B', 'C', ...Object.values(IDENTITY_MODES)],
        description: 'A=character_lock_upload_image, B=describe_anonymous, C=structure_only.',
      },
      duration: {
        type: 'number',
        description: 'Optional target duration seconds override.',
      },
      aspect: {
        type: 'string',
        description: 'Optional target aspect ratio override (e.g. 9:16).',
      },
      notes: {
        type: 'string',
        description: 'Optional extra notes for the reverse pass.',
      },
      product_or_prop_swap: {
        type: 'string',
        description: 'Optional product/prop swap hint (do not expand appearance catalogs).',
      },
      model: {
        type: 'string',
        description: `Whitelist model that accepts video (default ${videoConfig.understand.defaultModel}).`,
      },
      max_tokens: {
        type: 'number',
        description: 'Optional output cap. Defaults to Config.understand.maxTokens.',
      },
    }),
    output: jsonOut,
    async execute(args, exec) {
      return sanitizeLosslessJson(await executeVideoReversePrompt({
        video: args.video,
        dest: args.dest,
        appendixDest: args.appendix_dest,
        identityMode: args.identity_mode,
        duration: args.duration,
        aspect: args.aspect,
        notes: args.notes,
        productOrPropSwap: args.product_or_prop_swap,
        model: args.model,
        maxTokens: args.max_tokens,
        signal: exec?.signal,
        headlessSkill: getHeadlessSkill(),
        inspirationLibrary: getInspirationLibrary(),
        assetLibrary: getAssetLibrary(),
        understand: videoConfig.understand,
      }))
    },
  })
}
