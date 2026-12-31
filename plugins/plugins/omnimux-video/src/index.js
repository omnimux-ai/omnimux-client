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
  'Local ffmpeg/audio ops (24 slugs; input holds fields; dest optional only for read-only ops). Inputs: abs path, http(s), @inspiration/@asset/@product.'

const MATTING_DESCRIPTION = 'Portrait (MODNet) or chroma-key (FFmpeg) matting; extra opts via video_process.'

const DEPTH_DESCRIPTION =
  'Monocular depth MP4 (Depth Anything V2 Small ONNX). Near=white, far=black; keeps audio. Fails fast with video-depth-deps-missing if runtime absent.'

const ANALYZE_DESCRIPTION =
  'Structured five-dimension breakdown + shot array via headlessSkill (`video-analyze`). Accepts local path, data:video URI, or @inspiration/@asset/@product ref; optional dest writes markdown.'

const REVERSE_DESCRIPTION =
  'Reverse a reference video (local path, data:video URI, or @inspiration/@asset/@product ref) into an I2V prompt JSON (prompt, appendix, beats) via headlessSkill (`video-reverse-prompt`). Silent/no-talking; optional dest/appendix_dest.'

const VIDEO_SNAKE_CASE_FIELDS = [
  ['videoUrl', 'video'],
  ['maxEdge', 'max_edge'],
  ['backgroundColor', 'background_color'],
  ['keyColor', 'key_color'],
  ['edgeBlur', 'edge_blur'],
  ['keepAudio', 'keep_audio'],
  ['startSeconds', 'start_seconds'],
  ['durationSeconds', 'duration_seconds'],
  ['sideBySide', 'side_by_side'],
]

export function remapVideoParamError(err) {
  if (!(err instanceof VideoError) || err.code !== 'video-invalid-input') return err
  let msg = err.message
  for (const [camel, snake] of VIDEO_SNAKE_CASE_FIELDS) {
    msg = msg.replace(new RegExp(`\\b${camel}\\b`, 'g'), snake)
  }
  return msg === err.message ? err : new VideoError(err.code, msg, {
    hint: err.hint,
    stderrTail: err.stderrTail,
    upstreamCode: err.upstreamCode,
    tried: err.tried,
  })
}

/**
 * Probe FFmpeg on first execution and share the asynchronous probe among callers.
 * Retry on a later request if the binaries were missing.
 * @param {ReturnType<typeof parseVideoConfig>} videoConfig
 * @param {{
 *   getFfmpegResolver?: () => any,
 *   explicitFfmpegPath?: string,
 *   getInspirationLibrary?: () => any,
 *   getAssetLibrary?: () => any,
 *   getProductsLibrary?: () => any,
 *   getMediaResolver?: () => any,
 * }} [options]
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
  const getInspirationLibrary = options.getInspirationLibrary
  const getAssetLibrary = options.getAssetLibrary
  const getProductsLibrary = options.getProductsLibrary
  const getMediaResolver = options.getMediaResolver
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
        return await executeVideoProcess({
          ...req,
          signal: linked.signal,
          bin,
          acquire,
          procs,
          videoConfig,
          mediaResolver: typeof getMediaResolver === 'function' ? getMediaResolver() : undefined,
          inspirationLibrary: typeof getInspirationLibrary === 'function' ? getInspirationLibrary() : undefined,
          assetLibrary: typeof getAssetLibrary === 'function' ? getAssetLibrary() : undefined,
          productsLibrary: typeof getProductsLibrary === 'function' ? getProductsLibrary() : undefined,
        })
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
  const getInspirationLibrary = () => {
    const api = readSeat(ctx, 'inspirationLibrary')
    if (api && typeof api === 'object' && (typeof /** @type {any} */ (api).resolveManagedMedia === 'function' || typeof /** @type {any} */ (api).resolveLocalVideo === 'function')) {
      return /** @type {{ resolveManagedMedia?: (ref: string) => Promise<any> | any, resolveLocalVideo?: (ref: string) => Promise<any> | any }} */ (api)
    }
    return undefined
  }

  const getAssetLibrary = () => {
    const api = readSeat(ctx, 'assetLibrary')
    if (api && typeof api === 'object' && (typeof /** @type {any} */ (api).resolveManagedMedia === 'function' || typeof /** @type {any} */ (api).resolveLocalVideo === 'function')) {
      return /** @type {{ resolveManagedMedia?: (ref: string) => Promise<any> | any, resolveLocalVideo?: (ref: string) => Promise<any> | any }} */ (api)
    }
    return undefined
  }

  const getProductsLibrary = () => {
    const api = readSeat(ctx, 'productsLibrary')
    if (api && typeof api === 'object' && typeof /** @type {any} */ (api).resolveManagedMedia === 'function') {
      return /** @type {{ resolveManagedMedia: (ref: string) => Promise<any> | any }} */ (api)
    }
    return undefined
  }

  const getMediaResolver = () => {
    const api = readSeat(ctx, 'mediaResolver')
    if (api && typeof api === 'object' && typeof /** @type {any} */ (api).resolveReference === 'function') {
      return /** @type {{ resolveReference: (ref: string, auth?: object, signal?: AbortSignal) => Promise<any> }} */ (api)
    }
    return undefined
  }

  const { processApi, dispose } = createVideoProcessApi(videoConfig, {
    getFfmpegResolver: () => (typeof ctx.get === 'function' ? ctx.get('ffmpegResolver') : undefined),
    explicitFfmpegPath,
    getInspirationLibrary,
    getAssetLibrary,
    getProductsLibrary,
    getMediaResolver,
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
          'audio_extract:{videoUrl,outputFormat?:mp3|m4a|wav,startSeconds?,durationSeconds?}. audio_prepare:{audioUrl,outputFormat?:mp3|m4a|wav,sampleRate?,channels?}. ' +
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
          'video_depth:{videoUrl,mode?,maxEdge?,invert?,sideBySide?,keepAudio?,provider?,fps?}. ' +
          'video_matting:{videoUrl,engine?,mode?,background?,backgroundColor?,keyColor?,similarity?,blend?,edgeBlur?,keepAudio?}. ' +
          'video_audio_mix:{videoUrl,audioUrl,bgmUrl?,audioVolume?,bgmVolume?,offsetSec?,fitDuration?}.',
      },
      dest: {
        type: 'string',
        description: 'Output file path (single-file ops) or output dir (video_split/unit_split/scene_detect/survey/drive_prep/audio_stems). Omit only for media_metadata, audio_analyze, video_forensics, or video_scene_detect when extractFrames=false and extractShotFrames!=true.',
      },
    }, { additionalProperties: false }),
    output: jsonOut,
    async execute(args, exec) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      return sanitizeLosslessJson(await processApi.execute({
        capability: safeArgs.capability,
        input: safeArgs.input,
        dest: safeArgs.dest,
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
        description: 'Local absolute path, http(s) URL, or @inspiration/... / @asset/... virtual reference of the source video.',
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
        description: 'Long-edge resize before inference (integer >= 0; omit for mode default, 0 = source rounded to multiples of 14).',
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
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      try {
        return sanitizeLosslessJson(await processApi.execute({
          capability: 'video_depth',
          input: {
            videoUrl: safeArgs.video,
            mode: safeArgs.mode,
            maxEdge: safeArgs.max_edge,
            invert: safeArgs.invert,
            sideBySide: safeArgs.side_by_side,
            keepAudio: safeArgs.keep_audio,
            startSeconds: safeArgs.start_seconds,
            durationSeconds: safeArgs.duration_seconds,
            provider: safeArgs.provider,
            fps: safeArgs.fps,
          },
          dest: safeArgs.dest,
          signal: exec?.signal,
        }))
      } catch (err) {
        throw remapVideoParamError(err)
      }
    },
  })

  ctx.tools.register({
    name: 'video_matting',
    description: MATTING_DESCRIPTION,
    parameters: objectParams({
      video: { type: 'string', required: true, description: 'Source path, URL, or @ref.' },
      dest: { type: 'string', required: true, description: 'Output path.' },
      engine: { type: 'string', enum: ['portrait', 'chroma'], description: 'Default portrait.' },
      mode: { type: 'string', enum: ['fast', 'quality'], description: 'Default fast.' },
      background: { type: 'string', enum: ['transparent', 'green', 'color', 'blur', 'mask'], description: 'Output bg.' },
      background_color: { type: 'string', description: '#RRGGBB (bg=color).' },
      key_color: { type: 'string', description: '#RRGGBB (chroma).' },
      similarity: { type: 'number', description: '0.01-1 (chroma).' },
      blend: { type: 'number', description: '0-1 (chroma).' },
      edge_blur: { type: 'number', description: '0-12.' },
      keep_audio: { type: 'boolean', description: 'Default true.' },
    }),
    output: jsonOut,
    async execute(args, exec) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      try {
        return sanitizeLosslessJson(await processApi.execute({
          capability: 'video_matting',
          input: {
            videoUrl: safeArgs.video,
            engine: safeArgs.engine,
            mode: safeArgs.mode,
            background: safeArgs.background,
            backgroundColor: safeArgs.background_color,
            edgeBlur: safeArgs.edge_blur,
            keyColor: safeArgs.key_color,
            similarity: safeArgs.similarity,
            blend: safeArgs.blend,
            keepAudio: safeArgs.keep_audio,
          },
          dest: safeArgs.dest,
          signal: exec?.signal,
        }))
      } catch (err) {
        throw remapVideoParamError(err)
      }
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
        description: videoConfig.understand.defaultModel
          ? `Whitelist model that accepts video (default ${videoConfig.understand.defaultModel}).`
          : 'Whitelist model that accepts video; omit to use plugin model settings or the active session model.',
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
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      return sanitizeLosslessJson(await executeVideoAnalyze({
        video: safeArgs.video,
        dest: safeArgs.dest,
        model: safeArgs.model,
        maxTokens: safeArgs.max_tokens,
        notes: safeArgs.notes,
        forensics: safeArgs.forensics,
        audioAnalysis: safeArgs.audio_analysis,
        sessionId: exec?.agent?.session?.id,
        signal: exec?.signal,
        headlessSkill: getHeadlessSkill(),
        mediaResolver: getMediaResolver(),
        inspirationLibrary: getInspirationLibrary(),
        assetLibrary: getAssetLibrary(),
        productsLibrary: getProductsLibrary(),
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
        description: videoConfig.understand.defaultModel
          ? `Whitelist model that accepts video (default ${videoConfig.understand.defaultModel}).`
          : 'Whitelist model that accepts video; omit to use plugin model settings or the active session model.',
      },
      max_tokens: {
        type: 'number',
        description: 'Optional output cap. Defaults to Config.understand.maxTokens.',
      },
    }),
    output: jsonOut,
    async execute(args, exec) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      return sanitizeLosslessJson(await executeVideoReversePrompt({
        video: safeArgs.video,
        dest: safeArgs.dest,
        appendixDest: safeArgs.appendix_dest,
        identityMode: safeArgs.identity_mode,
        duration: safeArgs.duration,
        aspect: safeArgs.aspect,
        notes: safeArgs.notes,
        productOrPropSwap: safeArgs.product_or_prop_swap,
        model: safeArgs.model,
        maxTokens: safeArgs.max_tokens,
        sessionId: exec?.agent?.session?.id,
        signal: exec?.signal,
        headlessSkill: getHeadlessSkill(),
        mediaResolver: getMediaResolver(),
        inspirationLibrary: getInspirationLibrary(),
        assetLibrary: getAssetLibrary(),
        productsLibrary: getProductsLibrary(),
        understand: videoConfig.understand,
      }))
    },
  })
}
