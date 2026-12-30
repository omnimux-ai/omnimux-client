import { join } from 'node:path'
import { VideoError } from '../../errors.js'
import { runControlled } from '../ffmpeg.js'
import { parseProbeStdout } from '../frame-analysis.js'
import {
  PYTHON_CANDIDATES,
  UV_BIN_ENV_KEYS,
  UV_DEFAULT_PYTHON_VERSION,
  buildPythonImportCheckCode,
  buildUvRunArgs,
  clearUvCache,
  createPythonRuntimeResolver,
  extractMissingModules,
  probeUv,
  resolveExecutableScriptPath,
  resolveUvCandidates,
} from '../python-runtime.js'

export const slug = 'video_matting'
export const timeoutMs = 1_800_000 // 30 minutes
export const destKind = 'single'

export const MATTING_ENGINES = ['portrait', 'chroma']
export const MATTING_MODES = ['fast', 'quality']
export const MATTING_BACKGROUNDS = ['transparent', 'green', 'color', 'blur', 'mask']
export const PROVIDERS = ['auto', 'coreml', 'cuda', 'cpu']

/** Python packages the portrait matting engine imports at module scope. */
export const MATTING_PYTHON_MODULES = ['numpy', 'cv2', 'onnxruntime']
export const MATTING_PYTHON_CANDIDATES = PYTHON_CANDIDATES
export const UV_MATTING_PYTHON_VERSION = UV_DEFAULT_PYTHON_VERSION
export const UV_MATTING_PACKAGES = ['numpy', 'opencv-python-headless==4.10.0.84', 'onnxruntime']
export { UV_BIN_ENV_KEYS, clearUvCache, resolveUvCandidates, probeUv }

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/
const DEFAULT_GREEN = '#00b140'

const MATTING_DEPS_HINT =
  'Install them with `pip install onnxruntime opencv-python`, point Config.video.pythonPath / OMNIMUX_VIDEO_PYTHON_PATH at an interpreter that already has them, or make uv available (OMNIMUX_UV_PATH / UV_PATH) so the plugin can provision them itself.'

const mattingRuntime = createPythonRuntimeResolver({
  label: 'video_matting',
  modules: MATTING_PYTHON_MODULES,
  errorCode: 'video-matting-deps-missing',
  installHint: MATTING_DEPS_HINT,
})

export const resolveMattingRuntime = mattingRuntime.resolveRuntime
export const clearMattingPythonCache = mattingRuntime.clearCache
export const resolveMattingPythonCandidates = mattingRuntime.resolveCandidates
export const ensureMattingPython = mattingRuntime.ensurePython
export const selectMattingPython = mattingRuntime.selectPython

export function buildMattingRuntimeCheckCode(modules = MATTING_PYTHON_MODULES) {
  return buildPythonImportCheckCode(modules)
}

export function missingMattingModules(stderrTail) {
  return extractMissingModules(stderrTail)
}

function normalizeHex(raw, fallback = DEFAULT_GREEN) {
  const value = typeof raw === 'string' && raw.trim() ? raw.trim() : fallback
  return value.toLowerCase()
}

function hexToFfmpegColor(hex) {
  return `0x${hex.slice(1)}`
}

/**
 * Infer FFmpeg despill channel from a hex key color when green or blue dominates.
 * Returns null for neutral/red keys so skin tones are not skewed.
 */
export function inferDespillType(hex) {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  if (g > r + 20 && g >= b) return 'green'
  if (b > r + 20 && b > g) return 'blue'
  return null
}

function parseStrictNumber(raw, label) {
  if (typeof raw === 'boolean' || raw === '' || (typeof raw === 'string' && !raw.trim())) {
    throw new VideoError('video-invalid-input', `video_matting ${label} must be a valid number`)
  }
  const n = Number(raw)
  if (!Number.isFinite(n)) {
    throw new VideoError('video-invalid-input', `video_matting ${label} must be a finite number`)
  }
  return n
}

function validateNumberIn(raw, label, min, max) {
  if (raw === undefined || raw === null) return
  const n = parseStrictNumber(raw, label)
  if (n < min || n > max) {
    throw new VideoError('video-invalid-input', `video_matting ${label} must be finite in [${min}, ${max}]`)
  }
}

export function validate(input) {
  if (!String(input?.videoUrl || '').trim()) {
    throw new VideoError('video-invalid-input', 'video_matting requires videoUrl')
  }
  if (input.engine !== undefined && input.engine !== null) {
    const engine = String(input.engine).toLowerCase().trim()
    if (!MATTING_ENGINES.includes(engine)) {
      throw new VideoError(
        'video-invalid-input',
        `video_matting invalid engine '${input.engine}'. Available: ${MATTING_ENGINES.join(', ')}`,
      )
    }
  }
  if (input.mode !== undefined && input.mode !== null) {
    const mode = String(input.mode).toLowerCase().trim()
    if (!MATTING_MODES.includes(mode)) {
      throw new VideoError(
        'video-invalid-input',
        `video_matting invalid mode '${input.mode}'. Available: ${MATTING_MODES.join(', ')}`,
      )
    }
  }
  if (input.background !== undefined && input.background !== null) {
    const bg = String(input.background).toLowerCase().trim()
    if (!MATTING_BACKGROUNDS.includes(bg)) {
      throw new VideoError(
        'video-invalid-input',
        `video_matting invalid background '${input.background}'. Available: ${MATTING_BACKGROUNDS.join(', ')}`,
      )
    }
  }
  if (input.backgroundColor !== undefined && input.backgroundColor !== null) {
    if (typeof input.backgroundColor !== 'string' || !HEX_COLOR_RE.test(input.backgroundColor.trim())) {
      throw new VideoError('video-invalid-input', 'video_matting backgroundColor must be #RRGGBB')
    }
  }
  if (input.keyColor !== undefined && input.keyColor !== null) {
    if (typeof input.keyColor !== 'string' || !HEX_COLOR_RE.test(input.keyColor.trim())) {
      throw new VideoError('video-invalid-input', 'video_matting keyColor must be #RRGGBB')
    }
  }
  validateNumberIn(input.blurAmount, 'blurAmount', 1, 40)
  validateNumberIn(input.edgeBlur, 'edgeBlur', 0, 12)
  validateNumberIn(input.similarity, 'similarity', 0.01, 1.0)
  validateNumberIn(input.blend, 'blend', 0.0, 1.0)

  if (input.despill !== undefined && input.despill !== null && typeof input.despill !== 'boolean') {
    throw new VideoError('video-invalid-input', 'video_matting despill must be a boolean')
  }
  if (input.keepAudio !== undefined && input.keepAudio !== null && typeof input.keepAudio !== 'boolean') {
    throw new VideoError('video-invalid-input', 'video_matting keepAudio must be a boolean')
  }
  if (input.maxEdge !== undefined && input.maxEdge !== null) {
    const me = parseStrictNumber(input.maxEdge, 'maxEdge')
    if (!Number.isInteger(me) || me < 0) {
      throw new VideoError('video-invalid-input', 'video_matting maxEdge must be an integer >= 0')
    }
  }
  if (input.fps !== undefined && input.fps !== null) {
    const fps = parseStrictNumber(input.fps, 'fps')
    if (fps <= 0) {
      throw new VideoError('video-invalid-input', 'video_matting fps must be > 0')
    }
  }
  if (input.startSeconds !== undefined && input.startSeconds !== null) {
    const ss = parseStrictNumber(input.startSeconds, 'startSeconds')
    if (ss < 0) {
      throw new VideoError('video-invalid-input', 'video_matting startSeconds must be >= 0')
    }
  }
  if (input.durationSeconds !== undefined && input.durationSeconds !== null) {
    const ds = parseStrictNumber(input.durationSeconds, 'durationSeconds')
    if (ds <= 0) {
      throw new VideoError('video-invalid-input', 'video_matting durationSeconds must be > 0')
    }
  }
  const prov = input.device ?? input.provider
  if (prov !== undefined && prov !== null) {
    const p = String(prov).toLowerCase().trim()
    if (!PROVIDERS.includes(p)) {
      throw new VideoError(
        'video-invalid-input',
        `video_matting invalid provider '${prov}'. Available: ${PROVIDERS.join(', ')}`,
      )
    }
  }
}

export function normalizeMattingOptions(input = {}) {
  const engine = MATTING_ENGINES.includes(String(input.engine || '').toLowerCase().trim())
    ? String(input.engine).toLowerCase().trim()
    : 'portrait'
  const mode = MATTING_MODES.includes(String(input.mode || '').toLowerCase().trim())
    ? String(input.mode).toLowerCase().trim()
    : 'fast'
  const background = MATTING_BACKGROUNDS.includes(String(input.background || '').toLowerCase().trim())
    ? String(input.background).toLowerCase().trim()
    : 'transparent'
  const backgroundColor = normalizeHex(
    background === 'green' ? DEFAULT_GREEN : input.backgroundColor,
    DEFAULT_GREEN,
  )
  const keyColor = normalizeHex(input.keyColor, DEFAULT_GREEN)
  const blurAmount = input.blurAmount !== undefined && input.blurAmount !== null ? Number(input.blurAmount) : 12
  const edgeBlur = input.edgeBlur !== undefined && input.edgeBlur !== null ? Number(input.edgeBlur) : 1
  const similarity = input.similarity !== undefined && input.similarity !== null ? Number(input.similarity) : 0.15
  const blend = input.blend !== undefined && input.blend !== null ? Number(input.blend) : 0.08
  const despill = input.despill !== false
  const keepAudio = input.keepAudio !== false
  return { engine, mode, background, backgroundColor, keyColor, blurAmount, edgeBlur, similarity, blend, despill, keepAudio }
}

/**
 * Build CLI args for scripts/matting_engine.py
 */
export function buildMattingCliArgs(input, { scriptPath, inputPath, outputPath, modelsDir, mode = 'fast' }) {
  const args = [
    scriptPath,
    '--preset', String(mode),
    '--input', String(inputPath),
    '--output', String(outputPath),
  ]
  if (input?.maxEdge !== undefined && input?.maxEdge !== null) {
    args.push('--max-edge', String(input.maxEdge))
  }
  if (input?.fps !== undefined && input?.fps !== null) {
    args.push('--fps', String(input.fps))
  }
  if (input?.startSeconds !== undefined && input?.startSeconds !== null) {
    args.push('--start', String(input.startSeconds))
  }
  if (input?.durationSeconds !== undefined && input?.durationSeconds !== null) {
    args.push('--duration', String(input.durationSeconds))
  }
  const prov = input?.device ?? input?.provider
  if (prov) {
    args.push('--provider', String(prov).toLowerCase().trim())
  }
  if (input?.temporal === false) {
    args.push('--no-temporal')
  }
  if (modelsDir && String(modelsDir).trim()) {
    args.push('--models-dir', String(modelsDir).trim())
  }
  return args
}

export function buildUvMattingArgs({ scriptPath, input, inputPath, outputPath, modelsDir, mode = 'fast' }) {
  const engineArgs = buildMattingCliArgs(input, {
    scriptPath,
    inputPath,
    outputPath,
    modelsDir,
    mode,
  }).slice(1)
  return buildUvRunArgs({
    pythonVersion: UV_MATTING_PYTHON_VERSION,
    packages: UV_MATTING_PACKAGES,
    scriptPath,
    engineArgs,
  })
}

function appendTrimInputArgs(args, input = {}) {
  const start = Number(input.startSeconds ?? 0) || 0
  if (start > 0) args.push('-ss', String(start))
  if (input.durationSeconds !== undefined && input.durationSeconds !== null && Number(input.durationSeconds) > 0) {
    args.push('-t', String(input.durationSeconds))
  }
}

function appendCodecArgs(args, { background, keepAudio, hasAudioStream, dest }) {
  const preserveAudio = keepAudio && hasAudioStream
  if (background === 'transparent') {
    args.push(
      '-c:v', 'libvpx-vp9',
      '-pix_fmt', 'yuva420p',
      '-auto-alt-ref', '0',
      '-b:v', '0',
      '-crf', '30',
      '-deadline', 'good',
      '-cpu-used', '2',
    )
    if (preserveAudio) {
      args.push('-map', '0:a:0?', '-c:a', 'libopus', '-b:a', '128k')
    } else {
      args.push('-an')
    }
    args.push('-f', 'webm', String(dest))
    return preserveAudio
  }
  args.push(
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-preset', 'veryfast',
    '-crf', '20',
  )
  if (preserveAudio) {
    args.push('-map', '0:a:0?', '-c:a', 'aac', '-b:a', '192k')
  } else {
    args.push('-an')
  }
  args.push('-movflags', '+faststart', '-f', 'mp4', String(dest))
  return preserveAudio
}

/**
 * Build FFmpeg args to pre-extract a frame-aligned segment (and optional FPS
 * resample) so Python portrait inference and final FFmpeg compositing share
 * the exact same frame sequence and PTS timeline.
 */
export function buildPortraitPrepArgs({ videoPath, dest, input = {} }) {
  const args = []
  appendTrimInputArgs(args, input)
  args.push('-i', String(videoPath))
  if (input.fps !== undefined && input.fps !== null) {
    args.push('-vf', `fps=${Number(input.fps)}`)
  }
  args.push(
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-preset', 'ultrafast',
    '-crf', '16',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-f', 'mp4',
    String(dest),
  )
  return args
}

/**
 * Pure FFmpeg chroma-key pipeline (zero Python/uv dependency).
 */
export function buildChromaKeyArgs({ videoPath, dest, input = {}, hasAudioStream = false }) {
  const opts = normalizeMattingOptions(input)
  const keyHex = hexToFfmpegColor(opts.keyColor)
  const bgHex = hexToFfmpegColor(opts.backgroundColor)
  const despillType = opts.despill ? inferDespillType(opts.keyColor) : null
  const despillFilter = despillType ? `,despill=type=${despillType}` : ''
  const keyChain = `chromakey=color=${keyHex}:similarity=${opts.similarity}:blend=${opts.blend}${despillFilter},format=yuva420p`
  const edgeChain = opts.edgeBlur > 0
    ? `[ck]split[ck_c][ck_a];[ck_a]alphaextract,gblur=sigma=${opts.edgeBlur}[a];[ck_c][a]alphamerge,format=yuva420p[fg]`
    : `[ck]format=yuva420p[fg]`

  let filterComplex
  if (opts.background === 'transparent') {
    filterComplex = `[0:v]${keyChain}[ck];${edgeChain}`
    filterComplex = filterComplex.replace('[fg]', '[out]')
  } else if (opts.background === 'mask') {
    filterComplex = `[0:v]${keyChain}[ck];${edgeChain};[fg]alphaextract,format=yuv420p[out]`
  } else if (opts.background === 'blur') {
    filterComplex = `[0:v]split[src_bg][src_fg];[src_bg]gblur=sigma=${opts.blurAmount}[bg];[src_fg]${keyChain}[ck];${edgeChain};[bg][fg]overlay=shortest=1:format=auto,format=yuv420p[out]`
  } else {
    // green / color
    filterComplex = `[0:v]split[src_bg][src_fg];[src_bg]format=yuv420p,drawbox=x=0:y=0:w=iw:h=ih:color=${bgHex}@1:t=fill[bg];[src_fg]${keyChain}[ck];${edgeChain};[bg][fg]overlay=shortest=1:format=auto,format=yuv420p[out]`
  }

  const args = []
  appendTrimInputArgs(args, input)
  args.push('-i', String(videoPath), '-filter_complex', filterComplex, '-map', '[out]')
  appendCodecArgs(args, { background: opts.background, keepAudio: opts.keepAudio, hasAudioStream, dest })
  return args
}

/**
 * Composite original video frames [0:v] with grayscale matte video [1:v].
 */
export function buildMattingCompositeArgs({ videoPath, mattePath, dest, input = {}, hasAudioStream = false }) {
  const opts = normalizeMattingOptions(input)
  const bgHex = hexToFfmpegColor(opts.backgroundColor)
  const blurPart = opts.edgeBlur > 0 ? `,gblur=sigma=${opts.edgeBlur}` : ''

  let filterComplex
  if (opts.background === 'transparent') {
    filterComplex = `[0:v]format=rgba[fg];[1:v][fg]scale2ref[a0][fg2];[a0]format=gray${blurPart}[a];[fg2][a]alphamerge,format=yuva420p[out]`
  } else if (opts.background === 'mask') {
    filterComplex = `[0:v]format=yuv420p[ref];[1:v][ref]scale2ref[a0][ref2];[ref2]nullsink;[a0]format=gray${blurPart},format=yuv420p[out]`
  } else if (opts.background === 'blur') {
    filterComplex = `[0:v]split[src_bg][src_fg];[src_bg]gblur=sigma=${opts.blurAmount},format=yuv420p[bg];[src_fg]format=yuv420p[fg];[1:v][fg]scale2ref[a0][fg2];[a0]format=gray${blurPart}[a];[bg][fg2][a]maskedmerge,format=yuv420p[out]`
  } else {
    // green / color
    filterComplex = `[0:v]split[src_bg][src_fg];[src_bg]format=yuv420p,drawbox=x=0:y=0:w=iw:h=ih:color=${bgHex}@1:t=fill[bg];[src_fg]format=yuv420p[fg];[1:v][fg]scale2ref[a0][fg2];[a0]format=gray${blurPart}[a];[bg][fg2][a]maskedmerge,format=yuv420p[out]`
  }

  const args = []
  appendTrimInputArgs(args, input)
  args.push('-i', String(videoPath), '-i', String(mattePath), '-filter_complex', filterComplex, '-map', '[out]', '-shortest')
  appendCodecArgs(args, { background: opts.background, keepAudio: opts.keepAudio, hasAudioStream, dest })
  return args
}

export async function execute(input, ctx) {
  validate(input)
  const out = ctx.dest
  const opts = normalizeMattingOptions(input)

  const videoPath = await ctx.materialize(input.videoUrl, 'matting_src')

  let hasAudioStream = false
  try {
    const probeRes = await ctx.runFprobe([
      '-show_entries', 'stream=codec_type,codec_name',
      '-of', 'json',
      videoPath,
    ])
    const info = JSON.parse(parseProbeStdout(probeRes) || '{}')
    const streams = Array.isArray(info.streams) ? info.streams : []
    hasAudioStream = streams.some((s) => s.codec_type === 'audio')
  } catch (error) {
    if (ctx.signal?.aborted || (error instanceof VideoError && error.code === 'video-canceled')) {
      throw error
    }
    hasAudioStream = false
  }

  const audioPreserved = opts.keepAudio && hasAudioStream
  const format = opts.background === 'transparent' ? 'webm' : 'mp4'

  if (opts.engine === 'chroma') {
    if (ctx.signal?.aborted) {
      throw new VideoError('video-canceled', 'video process canceled')
    }
    ctx.addFile(out)
    await ctx.runFfmpeg(buildChromaKeyArgs({ videoPath, dest: out, input, hasAudioStream }))
    return {
      files: [{
        path: out,
        kind: 'video',
        meta: {
          engine: 'chroma',
          background: opts.background,
          format,
          keyColor: opts.keyColor,
          audioPreserved,
        },
      }],
      result: {
        engine: 'chroma',
        background: opts.background,
        format,
        keyColor: opts.keyColor,
        audioPreserved,
      },
    }
  }

  // Portrait mode: resolve Python/uv runtime lazily before invoking MODNet ONNX.
  const configuredPython =
    ctx.videoConfig?.video?.pythonPath ||
    process.env.OMNIMUX_VIDEO_PYTHON_PATH ||
    process.env.DSH_VIDEO_PYTHON_PATH ||
    ''
  const modelsDir =
    process.env.OMNIMUX_MATTING_MODELS_DIR ||
    process.env.DSH_MATTING_MODELS_DIR ||
    ''

  const runtime = await resolveMattingRuntime({
    configured: configuredPython,
    signal: ctx.signal,
    procs: ctx.procs,
    runProbe: ctx.runMattingRuntimeProbe,
    runUvProbe: ctx.runUvProbe,
    useUv: ctx.mattingUseUv !== false,
  })

  // When trimming or overriding FPS, materialize a single frame-aligned source
  // so Python inference and final FFmpeg compositing share identical frames/PTS.
  const needsPrep =
    (input.startSeconds !== undefined && input.startSeconds !== null && Number(input.startSeconds) > 0)
    || (input.durationSeconds !== undefined && input.durationSeconds !== null && Number(input.durationSeconds) > 0)
    || (input.fps !== undefined && input.fps !== null)
  let portraitSourcePath = videoPath
  let compositeInput = input
  let pythonInput = input
  if (needsPrep) {
    portraitSourcePath = join(ctx.tmpDir, 'portrait_src.mp4')
    await ctx.runFfmpeg(buildPortraitPrepArgs({ videoPath, dest: portraitSourcePath, input }))
    compositeInput = { ...input, startSeconds: undefined, durationSeconds: undefined, fps: undefined }
    pythonInput = { ...input, startSeconds: undefined, durationSeconds: undefined, fps: undefined }
  }

  const scriptPath = await resolveExecutableScriptPath(
    new URL('../../../scripts/matting_engine.py', import.meta.url),
    { tmpDir: ctx.tmpDir },
  )
  const tmpMatte = join(ctx.tmpDir, 'matte_raw.mp4')
  const pyArgs = buildMattingCliArgs(pythonInput, {
    scriptPath,
    inputPath: portraitSourcePath,
    outputPath: tmpMatte,
    modelsDir,
    mode: opts.mode,
  })

  if (runtime.kind === 'uv') {
    const uvArgs = buildUvMattingArgs({
      scriptPath,
      input: pythonInput,
      inputPath: portraitSourcePath,
      outputPath: tmpMatte,
      modelsDir,
      mode: opts.mode,
    })
    if (typeof ctx.runUv === 'function') {
      await ctx.runUv(uvArgs, { timeoutMs })
    } else {
      await runControlled({
        cmd: runtime.bin,
        args: uvArgs,
        timeoutMs,
        signal: ctx.signal,
        procs: ctx.procs,
        failCode: 'video-matting-failed',
        cancelCode: 'video-canceled',
        timeoutCode: 'video-timeout',
      })
    }
  } else if (typeof ctx.runPython === 'function') {
    await ctx.runPython(pyArgs, { timeoutMs })
  } else {
    await runControlled({
      cmd: runtime.bin,
      args: pyArgs,
      timeoutMs,
      signal: ctx.signal,
      procs: ctx.procs,
      failCode: 'video-matting-failed',
      cancelCode: 'video-canceled',
      timeoutCode: 'video-timeout',
    })
  }

  if (ctx.signal?.aborted) {
    throw new VideoError('video-canceled', 'video process canceled')
  }
  ctx.addFile(out)
  await ctx.runFfmpeg(buildMattingCompositeArgs({
    videoPath: portraitSourcePath,
    mattePath: tmpMatte,
    dest: out,
    input: compositeInput,
    hasAudioStream,
  }))

  return {
    files: [{
      path: out,
      kind: 'video',
      meta: {
        engine: 'portrait',
        model: 'modnet-onnx',
        preset: opts.mode,
        background: opts.background,
        format,
        audioPreserved,
      },
    }],
    result: {
      engine: 'portrait',
      model: 'modnet-onnx',
      preset: opts.mode,
      background: opts.background,
      format,
      audioPreserved,
      python: runtime.kind === 'uv'
        ? `uv (managed python ${UV_MATTING_PYTHON_VERSION})`
        : runtime.bin,
    },
  }
}
