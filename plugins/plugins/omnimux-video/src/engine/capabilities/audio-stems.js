import { stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { VideoError } from '../../errors.js'
import { runControlled } from '../ffmpeg.js'
import { resolveInputPath } from '../remote-media.js'
import {
  UV_DEFAULT_PYTHON_VERSION,
  buildUvRunArgs,
  createPythonRuntimeResolver,
} from '../python-runtime.js'
import { validateSafeLocalDestPath } from './clean-region.js'

export const slug = 'audio_stems'
export const timeoutMs = 900_000 // 15 minutes
export const destKind = 'multi'

export const STEMS_PYTHON_MODULES = ['numpy', 'onnxruntime']
export const UV_STEMS_PYTHON_VERSION = UV_DEFAULT_PYTHON_VERSION
export const UV_STEMS_PACKAGES = ['numpy', 'onnxruntime']

const STEMS_DEPS_HINT =
  'Install them with `pip install numpy onnxruntime`, point Config.video.pythonPath / OMNIMUX_VIDEO_PYTHON_PATH at an interpreter that already has them, or make uv available (OMNIMUX_UV_PATH / UV_PATH) so the plugin can provision them itself.'

const stemsRuntime = createPythonRuntimeResolver({
  label: 'audio_stems',
  modules: STEMS_PYTHON_MODULES,
  errorCode: 'audio-stems-deps-missing',
  installHint: STEMS_DEPS_HINT,
})

export const clearStemsPythonCache = stemsRuntime.clearCache
export const selectStemsPython = stemsRuntime.selectPython
export const resolveStemsRuntime = stemsRuntime.resolveRuntime

function resolveSource(input) {
  const v = input && typeof input === 'object' ? input : {}
  return v.mediaUrl ?? v.videoUrl ?? v.audioUrl ?? ''
}

export function validate(input) {
  if (!String(resolveSource(input) || '').trim()) {
    throw new VideoError('video-invalid-input', 'audio_stems requires mediaUrl / videoUrl / audioUrl')
  }
  if (input?.threads !== undefined && input?.threads !== null) {
    const t = Number(input.threads)
    if (!Number.isInteger(t) || t < 0 || t > 32) {
      throw new VideoError('video-invalid-input', 'threads must be an integer in [0, 32]')
    }
  }
  if (input?.modelPath !== undefined && input?.modelPath !== null && input?.modelPath !== '') {
    validateSafeLocalDestPath(input.modelPath, 'modelPath')
  }
}

/**
 * Build CLI arguments for scripts/stems_engine.py.
 * `modelUrl` and `modelsDir` are resolved strictly from config/env, never untrusted tool input.
 */
export function buildStemsCliArgs(input, { scriptPath, inputPath, outputDir, ffmpegBin = 'ffmpeg', modelsDir = '' }) {
  const args = [
    scriptPath,
    '--input', String(inputPath),
    '--output-dir', String(outputDir),
    '--ffmpeg', String(ffmpegBin || 'ffmpeg'),
  ]
  if (input?.modelPath !== undefined && input?.modelPath !== null && String(input.modelPath).trim()) {
    args.push('--model', validateSafeLocalDestPath(input.modelPath, 'modelPath'))
  }
  const modelUrl = String(process.env.OMNIMUX_STEMS_MODEL_URL || '').trim()
  if (modelUrl) args.push('--model-url', modelUrl)
  const resolvedModelsDir = String(modelsDir || process.env.OMNIMUX_STEMS_MODELS_DIR || '').trim()
  if (resolvedModelsDir) args.push('--models-dir', resolvedModelsDir)
  if (input?.threads !== undefined && input?.threads !== null) {
    args.push('--threads', String(input.threads))
  }
  return args
}

/**
 * Build `uv run --no-project --python 3.11 --with numpy --with onnxruntime python stems_engine.py ...`.
 */
export function buildUvStemsArgs(opts) {
  const engineArgs = buildStemsCliArgs(opts.input, opts).slice(1)
  return buildUvRunArgs({
    pythonVersion: UV_STEMS_PYTHON_VERSION,
    packages: UV_STEMS_PACKAGES,
    scriptPath: opts.scriptPath,
    engineArgs,
  })
}

function parseProbeStdout(probeRes) {
  if (typeof probeRes === 'string') return probeRes
  if (probeRes && typeof probeRes === 'object' && typeof probeRes.stdout === 'string') return probeRes.stdout
  return String(probeRes || '')
}

function parseCompleteSummary(stdoutText) {
  const lines = String(stdoutText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const jsonLine = [...lines].reverse().find((l) => l.startsWith('{') && l.endsWith('}'))
  if (!jsonLine) {
    throw new VideoError('audio-stems-failed', 'stems_engine.py did not emit a JSON summary line')
  }
  let parsed
  try {
    parsed = JSON.parse(jsonLine)
  } catch (err) {
    throw new VideoError('audio-stems-failed', `stems_engine.py emitted invalid JSON summary: ${err?.message || err}`)
  }
  if (!parsed || parsed.type !== 'complete') {
    throw new VideoError('audio-stems-failed', 'stems_engine.py did not return a complete JSON summary')
  }
  return parsed
}

/**
 * Execute ONNX vocal/instrumental separation via optional local Python or uv-managed runtime.
 * Bypasses Python/uv discovery cleanly when the input has no audio stream.
 */
export async function execute(input, ctx) {
  validate(input)
  const sourcePath = await resolveInputPath(resolveSource(input), 'audio-stems-input', ctx)

  // Check audio presence BEFORE probing Python/uv so silent clips skip runtime setup.
  let hasAudioStream = false
  let probedDuration = 0
  try {
    const probeRes = await ctx.runFprobe([
      '-show_entries', 'stream=codec_type,duration:format=duration',
      '-of', 'json',
      sourcePath,
    ])
    const info = JSON.parse(parseProbeStdout(probeRes) || '{}')
    const streams = Array.isArray(info.streams) ? info.streams : []
    hasAudioStream = streams.some((s) => s?.codec_type === 'audio')
    const rawDur = Number(info?.format?.duration ?? streams[0]?.duration ?? 0)
    probedDuration = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur * 1000) / 1000 : 0
  } catch (error) {
    if (ctx.signal?.aborted || (error instanceof VideoError && error.code === 'video-canceled')) {
      throw error
    }
    throw new VideoError('video-ffmpeg-failed', `audio_stems failed to probe input streams: ${error?.message || error}`)
  }

  if (!hasAudioStream) {
    return {
      files: [],
      result: {
        no_audio_stream: true,
        durationSeconds: probedDuration,
      },
    }
  }

  const configuredPython =
    ctx.videoConfig?.video?.pythonPath ||
    process.env.OMNIMUX_VIDEO_PYTHON_PATH ||
    process.env.DSH_VIDEO_PYTHON_PATH ||
    ''
  const modelsDir =
    ctx.videoConfig?.video?.stemsModelsDir ||
    process.env.OMNIMUX_STEMS_MODELS_DIR ||
    ''

  const runtime = await resolveStemsRuntime({
    configured: configuredPython,
    signal: ctx.signal,
    procs: ctx.procs,
    runProbe: ctx.runStemsRuntimeProbe,
    runUvProbe: ctx.runUvProbe,
    useUv: ctx.stemsUseUv !== false,
  })

  const scriptPath = fileURLToPath(new URL('../../../scripts/stems_engine.py', import.meta.url))
  const ffmpegBin = ctx.bin?.ffmpeg || 'ffmpeg'
  const origPath = join(ctx.dest, 'original.wav')
  const vocalsPath = join(ctx.dest, 'vocals.wav')
  const musicPath = join(ctx.dest, 'music.wav')

  ctx.addFile(origPath)
  ctx.addFile(vocalsPath)
  ctx.addFile(musicPath)

  const cliOpts = {
    input,
    scriptPath,
    inputPath: sourcePath,
    outputDir: ctx.dest,
    ffmpegBin,
    modelsDir,
  }

  let procOut
  if (runtime.kind === 'uv') {
    const uvArgs = buildUvStemsArgs(cliOpts)
    procOut = typeof ctx.runUv === 'function'
      ? await ctx.runUv(uvArgs, { timeoutMs })
      : await runControlled({
        cmd: runtime.bin,
        args: uvArgs,
        timeoutMs,
        signal: ctx.signal,
        procs: ctx.procs,
        failCode: 'audio-stems-failed',
        cancelCode: 'video-canceled',
        timeoutCode: 'video-timeout',
      })
  } else {
    const pyArgs = buildStemsCliArgs(input, cliOpts)
    procOut = typeof ctx.runPython === 'function'
      ? await ctx.runPython(pyArgs, { timeoutMs })
      : await runControlled({
        cmd: runtime.bin,
        args: pyArgs,
        timeoutMs,
        signal: ctx.signal,
        procs: ctx.procs,
        failCode: 'audio-stems-failed',
        cancelCode: 'video-canceled',
        timeoutCode: 'video-timeout',
      })
  }

  const summary = parseCompleteSummary(parseProbeStdout(procOut))

  // Verify the three expected WAV stems exist when running against the real filesystem.
  if (typeof ctx.runPython !== 'function' && typeof ctx.runUv !== 'function') {
    for (const p of [origPath, vocalsPath, musicPath]) {
      let info
      try {
        info = await stat(p)
      } catch (err) {
        throw new VideoError('audio-stems-failed', `expected stem output missing or unreadable (${p}): ${err?.message || err}`)
      }
      if (!info.isFile() || info.size <= 0) {
        throw new VideoError('audio-stems-failed', `expected stem output missing or empty: ${p}`)
      }
    }
  }

  return {
    files: [
      { path: origPath, kind: 'audio', meta: { stem: 'original' } },
      { path: vocalsPath, kind: 'audio', meta: { stem: 'vocals' } },
      { path: musicPath, kind: 'audio', meta: { stem: 'music' } },
    ],
    result: {
      model: summary.model || 'UVR-MDX-NET-Inst_HQ_3.onnx',
      sampleRate: Number(summary.sampleRate) || 44100,
      durationSeconds: Number(summary.durationSeconds) || 0,
      originalPath: origPath,
      vocalsPath,
      musicPath,
      originalDb: Number(summary.originalDb ?? 0),
      vocalsDb: Number(summary.vocalsDb ?? 0),
      musicDb: Number(summary.musicDb ?? 0),
      python: runtime.kind === 'uv'
        ? `uv (managed python ${UV_STEMS_PYTHON_VERSION})`
        : runtime.bin,
    },
  }
}
