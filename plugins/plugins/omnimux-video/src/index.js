import { parseVideoConfig, Config } from './config.js'
import { VideoError } from './errors.js'
import { JSON_TOOL_OUTPUT as jsonOut, objectParams, sanitizeLosslessJson } from '../lib/host-kit.js'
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

const PROCESS_DESCRIPTION =
  'Local ffmpeg/audio processing (23 capabilities; input holds fields; dest is file or dir). ' +
  'Inputs: abs paths or http(s) URLs. Forensics/survey/clean/drive/audio/stems/cuts/compare/retime/export/depth/matting.'

const MATTING_DESCRIPTION =
  'Extract a portrait subject (MODNet ONNX, Apache-2.0) or key out a solid screen color (FFmpeg chromakey + despill) locally with zero cloud API cost. ' +
  'Supports 5 background outputs: transparent (WebM VP9 yuva420p + Opus), green, color, blur, and mask (MP4 H.264 + AAC). ' +
  'chroma mode uses FFmpeg only; portrait mode lazily resolves local Python/uv + numpy/cv2/onnxruntime and verifies the ONNX SHA-256.'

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
        description: 'Operation slug.',
      },
      input: {
        type: 'object',
        required: true,
        additionalProperties: true,
        description:
          'media_metadata:{mediaUrl,mediaKind?}. video_trim:{videoUrl,startSeconds?,durationSeconds?|endSeconds?,keepAudio?,precise?}. video_crop:{videoUrl,x,y,width,height,normalized?,keepAudio?}. ' +
          'video_merge:{videoUrls[],keepAudio?}. video_split:{videoUrl,segments[]}. ' +
          'audio_extract:{videoUrl,outputFormat?,startSeconds?,durationSeconds?}. audio_prepare:{audioUrl,outputFormat?,sampleRate?,channels?}. ' +
          'audio_analyze:{mediaUrl,cuts?,sampleRate?,maxSeconds?,aigcDeclared?,platformMusicTag?}. audio_stems:{mediaUrl,modelPath?,threads?}. ' +
          'video_thumbnail_extract:{videoUrl,timeSeconds?,mode?,originalResolution?,exactTime?,width?,height?,maxEdge?,fit?}. ' +
          'video_inline_analysis_prepare:{videoUrl,maxRequestBytes?,preserveTimeline?,keepAudio?}. ' +
          'video_scene_detect:{videoUrl,detector?,threshold?,classifyTransitions?,extractFrames?,extractShotFrames?}. ' +
          'video_unit_split:{videoUrl,shots[]|shotCount,trimToSeconds?,keepAudio?,fallback?}. ' +
          'video_retime:{videoUrl|imageUrl,targetDurationSeconds|targetFrames,mode?,bookend?,seamTrimHeadFrames?,seamTrimTailFrames?,refVideoUrl?,zoomPerSecond?}. ' +
          'video_compare:{originalUrl,remakeUrl?,mode?:compare|reveal_slowmo,layout?,scoreDiff?,worstFrameDest?,revealStartSeconds?,revealEndSeconds?}. ' +
          'video_forensics:{videoUrl,maxAnalysisSeconds?,rhythmStepSeconds?,detectOverlays?,classifyTransitions?}. ' +
          'video_survey:{videoUrl,mode?:overview|zoom|pack_ir,maxTiles?,startSeconds?,endSeconds?,frameCount?,forensics?,analysisData?}. ' +
          'video_clean_region:{videoUrl|imageUrl,regions?:auto|[],method?:auto|delogo|blur,padFraction?,keepAudio?,previewDest?}. ' +
          'video_drive_prep:{mode?:prepare|join,videoUrl?,regions?,minSegmentSeconds?,maxSegmentSeconds?,beats?,shotCuts?,segments[]?,shotBoundaries[]?,keepAudio?}. ' +
          'slideshow_export:{imageUrls[],durationPerImage?,aspectRatio?,resolution?,transitionType?,audioUrl?}. ' +
          'video_export:{clips[],resolution?,aspectRatio?,subtitles?,timeline?}. ' +
          'video_depth:{videoUrl,mode?,maxEdge?,invert?,sideBySide?,keepAudio?,provider?,fps?}.',
      },
      dest: {
        type: 'string',
        required: true,
        description: 'Output file (single) or dir (multi); ignored when destKind=none.',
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

  ctx.tools.register({
    name: 'video_matting',
    description: MATTING_DESCRIPTION,
    parameters: objectParams({
      video: {
        type: 'string',
        required: true,
        description: 'Local absolute path or http(s) URL of the source video.',
      },
      dest: {
        type: 'string',
        required: true,
        description: 'Absolute output path (.webm for transparent background, .mp4 otherwise).',
      },
      engine: {
        type: 'string',
        enum: ['portrait', 'chroma'],
        description: 'portrait (default) = MODNet ONNX; chroma = pure FFmpeg chromakey + despill.',
      },
      mode: {
        type: 'string',
        enum: ['fast', 'quality'],
        description: 'Portrait precision preset: fast (default, quantized) or quality (fp32).',
      },
      background: {
        type: 'string',
        enum: ['transparent', 'green', 'color', 'blur', 'mask'],
        description: 'Output background mode (default transparent).',
      },
      background_color: {
        type: 'string',
        description: 'Solid background hex color (#RRGGBB) when background=color.',
      },
      blur_amount: {
        type: 'number',
        description: 'Background Gaussian blur sigma in [1, 40] when background=blur.',
      },
      edge_blur: {
        type: 'number',
        description: 'Matte edge feather sigma in [0, 12] (default 1).',
      },
      key_color: {
        type: 'string',
        description: 'Chroma key hex color (#RRGGBB, default #00b140).',
      },
      similarity: {
        type: 'number',
        description: 'Chroma key color similarity in [0.01, 1.0] (default 0.15).',
      },
      blend: {
        type: 'number',
        description: 'Chroma key edge blend in [0.0, 1.0] (default 0.08).',
      },
      despill: {
        type: 'boolean',
        description: 'Suppress green/blue color spill around keyed edges (default true).',
      },
      keep_audio: {
        type: 'boolean',
        description: 'Keep original audio track when present (default true).',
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
        description: 'ONNX execution provider preference for portrait mode (default auto).',
      },
      fps: {
        type: 'number',
        description: 'Optional output FPS override for portrait mode.',
      },
    }),
    output: jsonOut,
    async execute(args, exec) {
      return sanitizeLosslessJson(await processApi.execute({
        capability: 'video_matting',
        input: {
          videoUrl: args.video,
          engine: args.engine,
          mode: args.mode,
          background: args.background,
          backgroundColor: args.background_color,
          blurAmount: args.blur_amount,
          edgeBlur: args.edge_blur,
          keyColor: args.key_color,
          similarity: args.similarity,
          blend: args.blend,
          despill: args.despill,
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
      forensics: {
        type: 'object',
        description: 'Optional video_forensics JSON.',
      },
      audio_analysis: {
        type: 'object',
        description: 'Optional audio_analyze JSON.',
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
        forensics: args.forensics,
        audioAnalysis: args.audio_analysis,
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
