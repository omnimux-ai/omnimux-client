import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { VideoError } from '../../errors.js'
import { runControlled } from '../ffmpeg.js'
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
  resolveUvCandidates,
} from '../python-runtime.js'

export const slug = 'video_depth'
export const timeoutMs = 1_800_000 // 30 minutes
export const destKind = 'single'

export const PROVIDERS = ['auto', 'coreml', 'cuda', 'cpu']

/** fast = int8 model + long-edge 384 (default); quality = float32 + 518. */
export const DEPTH_MODES = ['fast', 'quality']

/** Python packages the depth engine imports at module scope. */
export const DEPTH_PYTHON_MODULES = ['numpy', 'cv2', 'onnxruntime']

/**
 * Auto-discovery order when no interpreter is configured explicitly. Newest
 * first; the configured value (Config.video.pythonPath / env) always wins and
 * never falls through to these.
 */
export const DEPTH_PYTHON_CANDIDATES = PYTHON_CANDIDATES

/** uv-managed fallback: the desktop app ships uv, so users need no Python install. */
export const UV_DEPTH_PYTHON_VERSION = UV_DEFAULT_PYTHON_VERSION
// Pin opencv to a version with published macOS/Windows/Linux wheels: newer 5.x
// releases fall back to a source build (cmake) and blow the first-run budget.
export const UV_DEPTH_PACKAGES = ['numpy', 'opencv-python-headless==4.10.0.84', 'onnxruntime']
export { UV_BIN_ENV_KEYS, clearUvCache, resolveUvCandidates, probeUv }

const DEPTH_DEPS_HINT =
  'Install them with `pip install onnxruntime opencv-python`, point Config.video.pythonPath / OMNIMUX_VIDEO_PYTHON_PATH at an interpreter that already has them, or make uv available (OMNIMUX_UV_PATH / UV_PATH) so the plugin can provision them itself.'

const depthRuntime = createPythonRuntimeResolver({
  label: 'video_depth',
  modules: DEPTH_PYTHON_MODULES,
  errorCode: 'video-depth-deps-missing',
  installHint: DEPTH_DEPS_HINT,
})

/** `uv run --with ... python depth_engine.py <engine args>` */
export function buildUvDepthArgs({ scriptPath, input, inputPath, outputPath, modelsDir, mode = 'fast' }) {
  const engineArgs = buildDepthCliArgs(input, {
    scriptPath,
    inputPath,
    outputPath,
    modelsDir,
    mode,
  }).slice(1)
  return buildUvRunArgs({
    pythonVersion: UV_DEPTH_PYTHON_VERSION,
    packages: UV_DEPTH_PACKAGES,
    scriptPath,
    engineArgs,
  })
}

export const resolveDepthRuntime = depthRuntime.resolveRuntime
export const clearDepthPythonCache = depthRuntime.clearCache
export const resolveDepthPythonCandidates = depthRuntime.resolveCandidates
export const ensureDepthPython = depthRuntime.ensurePython
export const selectDepthPython = depthRuntime.selectPython

/** `import a; import b` probe so missing deps fail before any model work starts. */
export function buildDepthRuntimeCheckCode(modules = DEPTH_PYTHON_MODULES) {
  return buildPythonImportCheckCode(modules)
}

/** Extract `No module named 'x'` names from a Python traceback tail. */
export function missingDepthModules(stderrTail) {
  return extractMissingModules(stderrTail)
}

export function validate(input) {
  if (!String(input?.videoUrl || '').trim()) {
    throw new VideoError('video-invalid-input', 'video_depth requires videoUrl')
  }
  if (input.maxEdge !== undefined && input.maxEdge !== null) {
    const me = Number(input.maxEdge)
    if (!Number.isInteger(me) || me < 0) {
      throw new VideoError('video-invalid-input', 'video_depth maxEdge must be an integer >= 0')
    }
  }
  if (input.fps !== undefined && input.fps !== null) {
    const fps = Number(input.fps)
    if (!Number.isFinite(fps) || fps <= 0) {
      throw new VideoError('video-invalid-input', 'video_depth fps must be > 0')
    }
  }
  if (input.startSeconds !== undefined && input.startSeconds !== null) {
    const ss = Number(input.startSeconds)
    if (!Number.isFinite(ss) || ss < 0) {
      throw new VideoError('video-invalid-input', 'video_depth startSeconds must be >= 0')
    }
  }
  if (input.durationSeconds !== undefined && input.durationSeconds !== null) {
    const ds = Number(input.durationSeconds)
    if (!Number.isFinite(ds) || ds <= 0) {
      throw new VideoError('video-invalid-input', 'video_depth durationSeconds must be > 0')
    }
  }
  if (input.mode !== undefined && input.mode !== null) {
    const mode = String(input.mode).toLowerCase().trim()
    if (!DEPTH_MODES.includes(mode)) {
      throw new VideoError(
        'video-invalid-input',
        `video_depth invalid mode '${input.mode}'. Available modes: ${DEPTH_MODES.join(', ')}`,
      )
    }
  }
  const prov = input.device ?? input.provider
  if (prov !== undefined && prov !== null) {
    const p = String(prov).toLowerCase().trim()
    if (!PROVIDERS.includes(p)) {
      throw new VideoError(
        'video-invalid-input',
        `video_depth invalid provider '${prov}'. Available providers: ${PROVIDERS.join(', ')}`,
      )
    }
  }
}

/**
 * Build CLI args for scripts/depth_engine.py
 * @param {object} input
 * @param {{ scriptPath: string, inputPath: string, outputPath: string, modelsDir?: string }} opts
 */
export function buildDepthCliArgs(input, { scriptPath, inputPath, outputPath, modelsDir, mode = 'fast' }) {
  const args = [
    scriptPath,
    '--preset', String(mode),
    '--input', String(inputPath),
    '--output', String(outputPath),
  ]
  const maxEdge = input?.maxEdge
  if (maxEdge !== undefined && maxEdge !== null) {
    args.push('--max-edge', String(maxEdge))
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
  if (input?.invert) args.push('--invert')
  if (input?.sideBySide) args.push('--side-by-side')
  if (modelsDir && String(modelsDir).trim()) {
    args.push('--models-dir', String(modelsDir).trim())
  }
  return args
}

/**
 * @param {string} videoPath
 * @param {string} audioPath
 * @param {object} input
 */
export function buildAudioExtractArgs(videoPath, audioPath, input = {}) {
  const args = []
  const start = Number(input.startSeconds ?? 0) || 0
  if (start > 0) args.push('-ss', String(start))
  args.push('-i', String(videoPath))
  if (input.durationSeconds !== undefined && input.durationSeconds !== null && Number(input.durationSeconds) > 0) {
    args.push('-t', String(input.durationSeconds))
  }
  args.push('-vn', '-c:a', 'aac', '-b:a', '192k', String(audioPath))
  return args
}

/**
 * @param {{ videoPath: string, audioPath?: string | null, dest: string, keepAudio?: boolean }} opts
 */
export function buildMuxArgs({ videoPath, audioPath, dest, keepAudio = true }) {
  const args = ['-i', String(videoPath)]
  if (keepAudio && audioPath) {
    args.push(
      '-i', String(audioPath),
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '20',
      '-c:a', 'aac',
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-shortest',
      '-movflags', '+faststart',
      String(dest),
    )
  } else {
    args.push(
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '20',
      '-an',
      '-movflags', '+faststart',
      String(dest),
    )
  }
  return args
}

function parseProbeStdout(probeRes) {
  if (typeof probeRes === 'string') return probeRes
  if (probeRes && typeof probeRes === 'object' && typeof probeRes.stdout === 'string') return probeRes.stdout
  return String(probeRes || '')
}

/**
 * @param {object} input
 * @param {{
 *   dest: string,
 *   tmpDir: string,
 *   signal?: AbortSignal,
 *   videoConfig?: { video: { pythonPath?: string, modelsDir?: string } },
 *   procs?: Set<unknown>,
 *   addFile: (path: string) => void,
 *   materialize: (urlOrPath: string, label: string) => Promise<string>,
 *   runFfmpeg: (args: string[]) => Promise<unknown>,
 *   runFprobe: (args: string[]) => Promise<{ stdout: string, stderr: string } | string>,
 *   runPython?: (args: string[], opts?: object) => Promise<unknown>,
 *   runUv?: (args: string[], opts?: object) => Promise<unknown>,
 *   runDepthRuntimeProbe?: (pythonBin: string, args: string[]) => Promise<unknown>,
 *   runUvProbe?: (uvBin: string, args: string[]) => Promise<unknown>,
 * }} ctx
 */
export async function execute(input, ctx) {
  validate(input)
  const out = ctx.dest

  const configuredPython =
    ctx.videoConfig?.video?.pythonPath ||
    process.env.OMNIMUX_VIDEO_PYTHON_PATH ||
    process.env.DSH_VIDEO_PYTHON_PATH ||
    ''
  const modelsDir =
    ctx.videoConfig?.video?.modelsDir ||
    process.env.OMNIMUX_VIDEO_MODELS_DIR ||
    process.env.DSH_VIDEO_MODELS_DIR ||
    ''
  const requestedMode =
    (typeof input?.mode === 'string' ? input.mode : '') ||
    ctx.videoConfig?.video?.depthMode ||
    process.env.OMNIMUX_VIDEO_DEPTH_MODE ||
    'fast'
  const depthMode = DEPTH_MODES.includes(String(requestedMode).toLowerCase().trim())
    ? String(requestedMode).toLowerCase().trim()
    : 'fast'

  // Dependency gate before any encode: explicit python config wins, then any
  // local python with numpy/cv2/onnxruntime, then uv-managed python (the
  // desktop app ships uv, so no user-installed Python is required).
  const runtime = await resolveDepthRuntime({
    configured: configuredPython,
    signal: ctx.signal,
    procs: ctx.procs,
    runProbe: ctx.runDepthRuntimeProbe,
    runUvProbe: ctx.runUvProbe,
    useUv: ctx.depthUseUv !== false,
  })

  const videoPath = await ctx.materialize(input.videoUrl, 'depth_src')

  let hasAudioStream = false
  try {
    const probeArgs = [
      '-show_entries', 'stream=codec_type,codec_name',
      '-of', 'json',
      videoPath,
    ]
    const probeRes = await ctx.runFprobe(probeArgs)
    const info = JSON.parse(parseProbeStdout(probeRes) || '{}')
    const streams = Array.isArray(info.streams) ? info.streams : []
    hasAudioStream = streams.some((s) => s.codec_type === 'audio')
  } catch (error) {
    if (ctx.signal?.aborted || (error instanceof VideoError && error.code === 'video-canceled')) {
      throw error
    }
    hasAudioStream = false
  }

  const keepAudio = input.keepAudio !== false && hasAudioStream
  const tmpAudio = join(ctx.tmpDir, 'audio_track.m4a')
  if (keepAudio) {
    try {
      await ctx.runFfmpeg(buildAudioExtractArgs(videoPath, tmpAudio, input))
    } catch (error) {
      if (ctx.signal?.aborted || (error instanceof VideoError && error.code === 'video-canceled')) {
        throw error
      }
      // Continue without audio if extraction fails.
    }
  }

  const scriptPath = fileURLToPath(new URL('../../../scripts/depth_engine.py', import.meta.url))
  const tmpDepth = join(ctx.tmpDir, 'depth_raw.mp4')

  const pyArgs = buildDepthCliArgs(input, {
    scriptPath,
    inputPath: videoPath,
    outputPath: tmpDepth,
    modelsDir,
    mode: depthMode,
  })

  if (runtime.kind === 'uv') {
    const uvArgs = buildUvDepthArgs({
      scriptPath,
      input,
      inputPath: videoPath,
      outputPath: tmpDepth,
      modelsDir,
      mode: depthMode,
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
        failCode: 'video-depth-failed',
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
      failCode: 'video-depth-failed',
      cancelCode: 'video-canceled',
      timeoutCode: 'video-timeout',
    })
  }

  if (ctx.signal?.aborted) {
    throw new VideoError('video-canceled', 'video process canceled')
  }
  ctx.addFile(out)
  await ctx.runFfmpeg(buildMuxArgs({
    videoPath: tmpDepth,
    audioPath: keepAudio ? tmpAudio : null,
    dest: out,
    keepAudio,
  }))

  return {
    files: [{
      path: out,
      kind: 'video',
      meta: {
        model: 'depth-anything-v2-small',
        invert: Boolean(input.invert),
        sideBySide: Boolean(input.sideBySide),
        maxEdge: input.maxEdge ?? 518,
      },
    }],
    result: {
      model: 'depth-anything-v2-small',
      convention: input.invert ? 'near=black, far=white' : 'near=white, far=black',
      audioPreserved: keepAudio,
      preset: depthMode,
      // Which runtime selection actually used (useful for support/evidence).
      python: runtime.kind === 'uv'
        ? `uv (managed python ${UV_DEPTH_PYTHON_VERSION})`
        : runtime.bin,
    },
  }
}
