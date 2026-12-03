/**
 * Non-destructive export post-processing: multi-aspect focal reframing (`crop` +
 * `scale`) integrated with two-pass FFmpeg `loudnorm`.
 * Zero `spawnSync`; uses `-protocol_whitelist file,pipe` on every FFmpeg/FFprobe input.
 */
import { ClipDomainError } from '../errors.js'
import { FFMPEG_PROTOCOL_WHITELIST, resolveFfmpegBinAsync, runControlled } from '../motion/ffmpegPipe.js'
import { probeMediaStreams } from './contactSheet.js'
import {
  ASPECT_SHAPES,
  computeReframeGeometry,
  validateExportRangeOptions,
  validateExportRangeRequest,
  validateExportReframeOptions,
} from './exportOptions.js'
import {
  buildLoudnormPass2Filter,
  DEFAULT_TRUE_PEAK_DBTP,
  measureMp4Loudness,
  normalizeMp4Loudness,
  validateLoudnessOptions,
} from './loudness.js'

export {
  ASPECT_SHAPES,
  computeReframeGeometry,
  validateExportRangeOptions,
  validateExportRangeRequest,
  validateExportReframeOptions,
}

const POST_PROCESS_FFMPEG_ERRORS = {
  canceled: 'canceled',
  timeout: 'export-reframe-failed',
  failed: 'export-reframe-failed',
}

export async function postProcessExportMp4({
  inputPath,
  outputPath,
  reframe,
  loudness,
  signal,
  bin,
  runChild,
}) {
  if (!reframe && !loudness) {
    throw ClipDomainError.invalidJson('postProcessExportMp4 requires reframe or loudness options.')
  }
  if (!reframe && loudness) {
    const loudnessOutput = await normalizeMp4Loudness({
      inputPath,
      outputPath,
      targetLufs: loudness.targetLufs,
      truePeakLimitDbtp: loudness.truePeakLimitDbtp ?? DEFAULT_TRUE_PEAK_DBTP,
      signal,
      bin,
      runChild,
    })
    return { loudness: loudnessOutput }
  }

  if (loudness) {
    validateLoudnessOptions({
      loudnessTargetLufs: loudness.targetLufs,
      truePeakLimitDbtp: loudness.truePeakLimitDbtp,
    })
  }
  const usable = bin ?? await resolveFfmpegBinAsync({ signal, runChild })
  if (!usable || usable.missing) {
    throw new ClipDomainError('export-ffmpeg-missing', 'FFmpeg and FFprobe are required for export reframing and loudness normalization.')
  }

  let probe
  try {
    probe = await probeMediaStreams({ bin: usable, filePath: inputPath, signal, runChild })
  } catch (error) {
    if (error?.code === 'canceled') throw error
    throw new ClipDomainError('export-reframe-failed', error?.message ?? 'Could not probe exported MP4 video stream.')
  }
  if (!probe || !Number.isFinite(probe.width) || !Number.isFinite(probe.height) || probe.width < 2 || probe.height < 2) {
    throw new ClipDomainError('export-reframe-failed', 'Exported MP4 is missing valid video dimensions for reframing.')
  }

  const geometry = computeReframeGeometry(probe.width, probe.height, reframe.aspectShape, { x: reframe.x, y: reframe.y })
  const vf = `crop=${geometry.cropW}:${geometry.cropH}:${geometry.cropX}:${geometry.cropY},scale=${geometry.outputWidth}:${geometry.outputHeight}:flags=lanczos,setsar=1`

  let measured
  let loudnessOutput
  if (loudness) {
    measured = await measureMp4Loudness({
      inputPath,
      targetLufs: loudness.targetLufs,
      truePeakLimitDbtp: loudness.truePeakLimitDbtp ?? DEFAULT_TRUE_PEAK_DBTP,
      signal,
      bin: usable,
      runChild,
    })
    loudnessOutput = {
      targetLufs: measured.targetLufs,
      truePeakLimitDbtp: measured.truePeakLimitDbtp,
      measuredInputLufs: measured.stats.inputI,
      measuredInputTruePeakDbtp: measured.stats.inputTp,
      applied: true,
    }
  }

  const audioArgs = measured
    ? ['-c:a', 'aac', '-b:a', '192k', '-af', buildLoudnormPass2Filter(measured)]
    : (probe.hasAudio ? ['-c:a', 'copy'] : ['-an'])

  await runControlled({
    cmd: usable.ffmpeg,
    args: [
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
      '-i', inputPath,
      '-vf', vf,
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-preset', 'veryfast',
      '-crf', '18',
      ...audioArgs,
      '-movflags', '+faststart',
      outputPath,
    ],
    timeoutMs: 180_000,
    signal,
    runChild,
    errorCodes: POST_PROCESS_FFMPEG_ERRORS,
  })

  return {
    width: geometry.outputWidth,
    height: geometry.outputHeight,
    reframe: {
      aspectShape: reframe.aspectShape,
      x: reframe.x,
      y: reframe.y,
      cropW: geometry.cropW,
      cropH: geometry.cropH,
      cropX: geometry.cropX,
      cropY: geometry.cropY,
      outputWidth: geometry.outputWidth,
      outputHeight: geometry.outputHeight,
    },
    ...(loudnessOutput ? { loudness: loudnessOutput } : {}),
  }
}
