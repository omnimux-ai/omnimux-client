/**
 * Async two-pass FFmpeg EBU R128 (`loudnorm`) post-processor for exported MP4s.
 * Zero `spawnSync`; uses `-protocol_whitelist file,pipe` on every FFmpeg/FFprobe input.
 */
import { ClipDomainError } from '../errors.js'
import { FFMPEG_PROTOCOL_WHITELIST, resolveFfmpegBinAsync, runControlled } from '../motion/ffmpegPipe.js'
import { probeMediaStreams } from './contactSheet.js'

const LOUDNESS_FFMPEG_ERRORS = {
  canceled: 'canceled',
  timeout: 'export-loudness-failed',
  failed: 'export-loudness-failed',
}

export const DEFAULT_TRUE_PEAK_DBTP = -1.5

export function validateLoudnessOptions({ loudnessTargetLufs, truePeakLimitDbtp } = {}) {
  if (loudnessTargetLufs === undefined && truePeakLimitDbtp === undefined) {
    return undefined
  }
  if (loudnessTargetLufs === undefined) {
    throw ClipDomainError.invalidJson('truePeakLimitDbtp requires loudnessTargetLufs.')
  }
  if (typeof loudnessTargetLufs !== 'number' || !Number.isFinite(loudnessTargetLufs)
    || loudnessTargetLufs < -36 || loudnessTargetLufs > -5) {
    throw ClipDomainError.invalidJson('loudnessTargetLufs must be a finite number between -36 and -5 LUFS.')
  }
  const peak = truePeakLimitDbtp === undefined ? DEFAULT_TRUE_PEAK_DBTP : truePeakLimitDbtp
  if (typeof peak !== 'number' || !Number.isFinite(peak) || peak < -9 || peak > 0) {
    throw ClipDomainError.invalidJson('truePeakLimitDbtp must be a finite number between -9 and 0 dBTP.')
  }
  return {
    targetLufs: loudnessTargetLufs,
    truePeakLimitDbtp: peak,
  }
}

export function parseLoudnormJson(stderr) {
  const text = String(stderr || '')
  let end = text.lastIndexOf('}')
  while (end >= 0) {
    let depth = 0
    for (let i = end; i >= 0; i -= 1) {
      const ch = text[i]
      if (ch === '}') depth += 1
      else if (ch === '{') {
        depth -= 1
        if (depth === 0) {
          const candidate = text.slice(i, end + 1)
          if (candidate.includes('"input_i"')) {
            try {
              const parsed = JSON.parse(candidate)
              if (parsed && typeof parsed === 'object' && Object.hasOwn(parsed, 'input_i')) {
                return parsed
              }
            } catch (error) {
              console.warn('[omnimux-clip] Skipping malformed loudnorm JSON block:', error?.message ?? error)
            }
          }
          break
        }
      }
    }
    end = text.lastIndexOf('}', end - 1)
  }
  return null
}

function finiteStat(stats, key) {
  const raw = stats?.[key]
  if (typeof raw === 'string' && raw.trim().toLowerCase() === '-inf') return Number.NEGATIVE_INFINITY
  const num = Number(raw)
  return Number.isFinite(num) ? num : Number.NaN
}

export async function normalizeMp4Loudness({
  inputPath,
  outputPath,
  targetLufs,
  truePeakLimitDbtp = DEFAULT_TRUE_PEAK_DBTP,
  signal,
  bin,
  runChild,
}) {
  validateLoudnessOptions({ loudnessTargetLufs: targetLufs, truePeakLimitDbtp })
  const usable = bin ?? await resolveFfmpegBinAsync({ signal, runChild })
  if (!usable || usable.missing) {
    throw new ClipDomainError('export-ffmpeg-missing', 'FFmpeg and FFprobe are required for target loudness normalization.')
  }

  let probe
  try {
    probe = await probeMediaStreams({ bin: usable, filePath: inputPath, signal, runChild })
  } catch (error) {
    if (error?.code === 'canceled') throw error
    throw new ClipDomainError('export-loudness-failed', error?.message ?? 'Could not probe exported MP4 audio stream.')
  }
  if (!probe?.hasAudio) {
    throw new ClipDomainError('export-loudness-no-audio', 'The exported MP4 does not contain an audio stream to normalize.')
  }

  const pass1 = await runControlled({
    cmd: usable.ffmpeg,
    args: [
      '-hide_banner',
      '-nostats',
      '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
      '-i', inputPath,
      '-vn',
      '-af', `loudnorm=I=${targetLufs}:TP=${truePeakLimitDbtp}:LRA=11:print_format=json`,
      '-f', 'null',
      '-',
    ],
    timeoutMs: 90_000,
    signal,
    runChild,
    errorCodes: LOUDNESS_FFMPEG_ERRORS,
  })

  const stats = parseLoudnormJson(pass1.stderr)
  if (!stats) {
    throw new ClipDomainError('export-loudness-failed', 'FFmpeg loudnorm pass 1 did not emit loudness measurement JSON.')
  }

  const inputI = finiteStat(stats, 'input_i')
  const inputTp = finiteStat(stats, 'input_tp')
  const inputLra = finiteStat(stats, 'input_lra')
  const inputThresh = finiteStat(stats, 'input_thresh')
  const targetOffset = finiteStat(stats, 'target_offset')
  if (
    inputI === Number.NEGATIVE_INFINITY
    || inputI <= -99
    || inputTp === Number.NEGATIVE_INFINITY
    || inputThresh === Number.NEGATIVE_INFINITY
  ) {
    throw new ClipDomainError('export-loudness-silent', 'Exported audio track is silent (-inf LUFS) and cannot be normalized.')
  }
  if (![inputI, inputTp, inputLra, inputThresh, targetOffset].every(Number.isFinite)) {
    throw new ClipDomainError('export-loudness-failed', 'FFmpeg loudnorm pass 1 returned non-finite loudness metrics.')
  }

  await runControlled({
    cmd: usable.ffmpeg,
    args: [
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
      '-i', inputPath,
      '-c:v', 'copy',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-af', [
        `loudnorm=I=${targetLufs}`,
        `TP=${truePeakLimitDbtp}`,
        'LRA=11',
        `measured_I=${inputI}`,
        `measured_TP=${inputTp}`,
        `measured_LRA=${inputLra}`,
        `measured_thresh=${inputThresh}`,
        `offset=${targetOffset}`,
        'linear=true',
        'print_format=summary',
      ].join(':'),
      '-movflags', '+faststart',
      outputPath,
    ],
    timeoutMs: 120_000,
    signal,
    runChild,
    errorCodes: LOUDNESS_FFMPEG_ERRORS,
  })

  return {
    targetLufs,
    truePeakLimitDbtp,
    measuredInputLufs: inputI,
    measuredInputTruePeakDbtp: inputTp,
    applied: true,
  }
}
