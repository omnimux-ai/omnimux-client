/**
 * Headless technical decode verification for exported MP4 files.
 * Zero `spawnSync` or synchronous filesystem I/O; every FFprobe/FFmpeg call
 * restricts protocols to `file,pipe` and never leaks host absolute paths.
 */
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { ClipDomainError, safeClipLabel } from '../errors.js'
import { FFMPEG_PROTOCOL_WHITELIST, resolveFfmpegBinAsync, runControlled } from '../motion/ffmpegPipe.js'

const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
const VERIFY_ERROR_CODES = Object.freeze({
  canceled: 'canceled',
  timeout: 'export-verification-timeout',
  failed: 'export-verification-failed',
})
const DECODER_ERROR_RE = /error while decoding|invalid data found|decoding error|corrupt/i
const FRAMEMD5_ROW_RE = /^\s*\d+,/m

export const EXPORT_REMAINING_HUMAN_CHECKS = Object.freeze([
  'Inspect key exported frames visually against the editing plan.',
  'Play through, seek, and replay the exported MP4 in the target player.',
  'Verify audible sound content, loudness feel, and lip/beat sync.',
])

function parseFrameRate(raw) {
  if (typeof raw !== 'string') return NaN
  const trimmed = raw.trim()
  if (!trimmed) return NaN
  const parts = trimmed.split('/').map(Number)
  const value = parts.length === 2 ? (parts[1] > 0 ? parts[0] / parts[1] : NaN) : parts[0]
  return Number.isFinite(value) && value > 0 && value <= 240 ? Number(value.toFixed(3)) : NaN
}

function classifyFailureReason(error, checkName) {
  if (error?.code === 'export-verification-timeout') return 'timeout'
  const text = String(error?.message ?? '')
  if (checkName === 'full-decode' && DECODER_ERROR_RE.test(text)) return 'decoder_error'
  return 'process_error'
}

function sanitizeDetail(message, fallback, filePath) {
  let cleaned = String(message ?? '')
  if (typeof filePath === 'string' && filePath.length > 0) {
    cleaned = cleaned.replaceAll(filePath, '[redacted]')
    const slashNormalized = filePath.replace(/\\/g, '/')
    if (slashNormalized !== filePath) cleaned = cleaned.replaceAll(slashNormalized, '[redacted]')
    const tailParts = slashNormalized.split('/').filter(Boolean)
    const fileName = tailParts.at(-1)
    if (fileName && fileName.length > 3) {
      cleaned = cleaned.replaceAll(fileName, '[file]')
    }
  }
  // Scrub full message before slicing so leading path prefixes are never severed.
  const scrubbed = cleaned
    .replace(/\b(?:https?|file|blob|data|javascript):[^\s"'<>]+/giu, '[redacted]')
    .replace(/(^|[\s"'(<:=])(?:[a-z]:[/\\]|~?\/(?!\s)|\\\\)[^\r\n"'<>)]+/giu, '$1[redacted]')
    .replace(/[\x00-\x1f\x7f-\x9f<>]/gu, ' ')
    .trim()
  const tail = scrubbed.length > 300 ? scrubbed.slice(-300) : scrubbed
  return safeClipLabel(tail, fallback)
}

async function hashOpenFile(fh, size) {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(256 * 1024)
  let offset = 0
  while (offset < size) {
    const toRead = Math.min(buffer.length, size - offset)
    const { bytesRead } = await fh.read(buffer, 0, toRead, offset)
    if (!bytesRead) throw new ClipDomainError('export-verification-failed', 'Exported MP4 ended unexpectedly while hashing.')
    hash.update(buffer.subarray(0, bytesRead))
    offset += bytesRead
  }
  return hash.digest('hex')
}

async function openRegularExportFile(filePath) {
  let fh
  try {
    fh = await open(filePath, READ_FLAGS)
    const stat = await fh.stat()
    if (!stat.isFile()) {
      await fh.close().catch(() => {})
      throw ClipDomainError.pathDenied('Export verification target must be a regular file.')
    }
    if (stat.size <= 0) {
      await fh.close().catch(() => {})
      throw new ClipDomainError('export-verification-failed', 'Exported MP4 file is empty.')
    }
    return { fh, stat }
  } catch (error) {
    if (fh) await fh.close().catch(() => {})
    if (error instanceof ClipDomainError) throw error
    if (error?.code === 'ELOOP' || error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'EISDIR') {
      throw ClipDomainError.pathDenied('Access to the exported MP4 was denied.')
    }
    throw new ClipDomainError('export-verification-failed', 'Could not open the exported MP4 for verification.')
  }
}

/**
 * Verify an exported MP4 on the Host using FFprobe metadata inspection,
 * strict FFmpeg full-stream decoding, three-point random seek checks,
 * SHA-256 computation, and file invariance checking.
 *
 * Returns `status: 'blocked'` (with `reason: 'ffmpeg-missing'`) when FFmpeg
 * or FFprobe is unavailable so pure WebCodecs exports remain usable; still
 * checks file digest/identity when `expectedSha256` or `fileStat` is provided.
 *
 * @param {{
 *   filePath: string,
 *   expected?: { width?: number, height?: number, fps?: number, durationSec?: number, audio?: 'optional'|'required'|'silent' },
 *   expectedSha256?: string,
 *   fileStat?: import('node:fs').Stats,
 *   containerVerified?: boolean,
 *   bin?: { ffmpeg?: string, ffprobe?: string, missing?: boolean },
 *   runChild?: Function,
 *   ffmpegResolver?: any,
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 *   totalTimeoutMs?: number,
 * }} options
 */
export async function verifyExportMp4({
  filePath,
  expected = {},
  expectedSha256,
  fileStat,
  containerVerified = false,
  bin,
  runChild,
  ffmpegResolver,
  signal,
  timeoutMs = 60_000,
  totalTimeoutMs = 90_000,
}) {
  const deadlineAt = Date.now() + Math.max(1000, totalTimeoutMs)
  const remainingTimeoutMs = () => {
    const left = deadlineAt - Date.now()
    return left <= 0 ? 0 : Math.min(timeoutMs, left)
  }

  const initial = await openRegularExportFile(filePath)
  const before = fileStat ?? initial.stat
  let preSha256
  try {
    preSha256 = await hashOpenFile(initial.fh, initial.stat.size)
  } finally {
    await initial.fh.close().catch(() => {})
  }

  const checks = []
  const pushCheck = (name, passed, details, reason = 'expectation_mismatch') => {
    checks.push({ name, status: passed ? 'passed' : 'failed', details, ...(passed ? {} : { reason }) })
  }
  const finish = (extra = {}) => {
    const status = checks.some((c) => c.status === 'failed')
      ? 'failed'
      : checks.some((c) => c.status === 'not_run')
        ? 'blocked'
        : 'passed'
    return {
      scope: 'technical',
      status,
      ...(extra.reason ? { reason: extra.reason } : {}),
      ...(extra.sha256 ? { sha256: extra.sha256 } : {}),
      ...(extra.videoCodec ? { videoCodec: extra.videoCodec } : {}),
      ...(extra.pixelFormat ? { pixelFormat: extra.pixelFormat } : {}),
      ...(Number.isInteger(extra.audioStreamCount) ? { audioStreamCount: extra.audioStreamCount } : {}),
      ...(extra.audioCodecs?.length ? { audioCodecs: extra.audioCodecs } : {}),
      ...(extra.decodedFrames > 0 ? { decodedFrames: extra.decodedFrames } : {}),
      ...(Number.isFinite(extra.fps) ? { fps: extra.fps } : {}),
      checks,
      remainingChecks: [...EXPORT_REMAINING_HUMAN_CHECKS],
    }
  }

  const identityMatches = before.dev === initial.stat.dev
    && before.ino === initial.stat.ino
    && before.size === initial.stat.size
    && before.mtimeMs === initial.stat.mtimeMs
  const expectedDigestMatches = !expectedSha256 || preSha256 === expectedSha256

  const usable = bin ?? await resolveFfmpegBinAsync({ signal, runChild, ffmpegResolver })
  if (!usable || usable.missing || !usable.ffmpeg || !usable.ffprobe) {
    if (containerVerified) {
      checks.push({
        name: 'mp4-container',
        status: 'passed',
        details: 'Verified by Host MP4 box walk and encoded packet probe.',
      })
    } else {
      checks.push({
        name: 'mp4-container',
        status: 'not_run',
        reason: 'tool_unavailable',
        details: 'FFprobe unavailable; container metadata verification was not run.',
      })
    }
    if (expectedSha256 || fileStat) {
      pushCheck(
        'unchanged-file',
        identityMatches && expectedDigestMatches,
        identityMatches && expectedDigestMatches
          ? 'File identity and SHA-256 matched expected values.'
          : 'File identity or SHA-256 did not match expected values.',
      )
    }
    checks.push({
      name: 'full-decode',
      status: 'not_run',
      reason: 'tool_unavailable',
      details: 'FFmpeg/FFprobe unavailable; full-stream decode and seek checks were not run.',
    })
    return finish({
      ...(identityMatches && expectedDigestMatches ? { reason: 'ffmpeg-missing' } : {}),
      sha256: preSha256,
    })
  }

  let probe
  try {
    const stepTimeout = remainingTimeoutMs()
    if (stepTimeout <= 0) {
      throw new ClipDomainError('export-verification-timeout', 'Export verification budget exhausted before FFprobe.')
    }
    const probed = await runControlled({
      cmd: usable.ffprobe,
      args: [
        '-v', 'error',
        '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
        '-print_format', 'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      timeoutMs: stepTimeout,
      signal,
      runChild,
      errorCodes: VERIFY_ERROR_CODES,
    })
    if (!String(probed.stdout ?? '').trim()) {
      checks.push({
        name: 'ffprobe',
        status: 'failed',
        reason: 'process_error',
        details: 'FFprobe returned empty metadata output.',
      })
      return finish({ sha256: preSha256 })
    }
    probe = JSON.parse(probed.stdout)
  } catch (error) {
    if (error?.code === 'canceled') throw error
    checks.push({
      name: 'ffprobe',
      status: 'failed',
      reason: classifyFailureReason(error, 'ffprobe'),
      details: sanitizeDetail(error?.message, 'FFprobe failed to inspect the exported MP4.', filePath),
    })
    return finish({ sha256: preSha256 })
  }

  const streams = Array.isArray(probe?.streams) ? probe.streams : []
  const video = streams.filter((s) => s?.codec_type === 'video')
  const audio = streams.filter((s) => s?.codec_type === 'audio')
  const formatNames = String(probe?.format?.format_name ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const videoStream = video[0]
  const width = Number(videoStream?.width)
  const height = Number(videoStream?.height)
  const videoCodec = typeof videoStream?.codec_name === 'string' && videoStream.codec_name.trim()
    ? videoStream.codec_name.trim()
    : undefined
  const pixelFormat = typeof videoStream?.pix_fmt === 'string' && videoStream.pix_fmt.trim()
    ? videoStream.pix_fmt.trim()
    : undefined
  const audioCodecs = audio
    .map((stream) => (typeof stream?.codec_name === 'string' ? stream.codec_name.trim() : ''))
    .filter(Boolean)

  pushCheck(
    'mp4-container',
    formatNames.includes('mp4'),
    formatNames.length ? `Container formats: ${formatNames.join(',')}.` : 'Container format missing.',
  )
  pushCheck(
    'video-stream',
    video.length === 1 && Boolean(videoCodec) && width >= 2 && height >= 2,
    `${video.length} video stream(s); codec=${videoCodec ?? 'none'}; pix_fmt=${pixelFormat ?? 'unknown'}.`,
  )
  if (expected?.width > 0 && expected?.height > 0) {
    pushCheck(
      'dimensions',
      width === expected.width && height === expected.height,
      `Actual ${width}x${height}; expected ${expected.width}x${expected.height}.`,
    )
  } else {
    pushCheck(
      'dimensions',
      Number.isFinite(width) && Number.isFinite(height) && width >= 2 && height >= 2,
      `Dimensions ${Number.isFinite(width) ? width : 0}x${Number.isFinite(height) ? height : 0}.`,
    )
  }

  const parsedAvg = parseFrameRate(videoStream?.avg_frame_rate)
  const parsedNominal = parseFrameRate(videoStream?.r_frame_rate)
  const parsedFps = Number.isFinite(parsedAvg) ? parsedAvg : parsedNominal
  const fps = Number.isFinite(parsedFps) ? parsedFps : 30
  if (expected?.fps > 0) {
    pushCheck(
      'frame-rate',
      Number.isFinite(parsedFps) && Math.abs(parsedFps - expected.fps) <= 0.05,
      Number.isFinite(parsedFps)
        ? `Actual ${parsedFps} fps; expected ${expected.fps} fps.`
        : `Frame rate missing or unparseable; expected ${expected.fps} fps.`,
    )
  }

  const audioPolicy = expected?.audio ?? 'optional'
  const allAudioHaveCodec = audio.every((stream) => typeof stream?.codec_name === 'string' && stream.codec_name.trim().length > 0)
  const audioOk = (audioPolicy === 'silent'
    ? audio.length === 0
    : audioPolicy === 'required'
      ? audio.length > 0
      : true) && allAudioHaveCodec
  const audioFailReason = audioPolicy === 'required' && audio.length === 0
    ? 'missing_audio'
    : audioPolicy === 'silent' && audio.length > 0
      ? 'unexpected_audio'
      : 'audio_codec'
  pushCheck(
    'audio-stream',
    audioOk,
    `${audio.length} audio stream(s); policy=${audioPolicy}; codecs=${audioCodecs.join(',') || 'none'}.`,
    audioFailReason,
  )

  const containerDuration = Number(probe?.format?.duration ?? NaN)
  const rawVideoDuration = Number(videoStream?.duration)
  const videoDuration = Number.isFinite(rawVideoDuration) && rawVideoDuration > 0
    ? rawVideoDuration
    : containerDuration
  const tolerance = Math.max(0.25, 2 / fps)
  const durationValid = Number.isFinite(videoDuration) && videoDuration > 0
    && (!Number.isFinite(containerDuration) || containerDuration <= 0 || Math.abs(containerDuration - videoDuration) <= tolerance)
    && (!(expected?.durationSec > 0) || Math.abs(videoDuration - expected.durationSec) <= tolerance)
  pushCheck(
    'duration',
    durationValid,
    `video=${Number.isFinite(videoDuration) ? videoDuration : 0}s; container=${Number.isFinite(containerDuration) ? containerDuration : 0}s${expected?.durationSec > 0 ? `; expected=${expected.durationSec}s` : ''}; tolerance=${tolerance.toFixed(3)}s.`,
  )

  let decodedFrames = 0
  let fullDecodePassed = false
  try {
    const stepTimeout = remainingTimeoutMs()
    if (stepTimeout <= 0) {
      throw new ClipDomainError('export-verification-timeout', 'Export verification budget exhausted before full-stream decode.')
    }
    const decoded = await runControlled({
      cmd: usable.ffmpeg,
      args: [
        '-hide_banner',
        '-loglevel', 'error',
        '-nostdin',
        '-xerror',
        '-err_detect', 'explode',
        '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
        '-i', filePath,
        '-map', '0:v:0',
        '-map', '0:a?',
        '-fps_mode', 'passthrough',
        '-progress', 'pipe:1',
        '-f', 'null',
        '-',
      ],
      timeoutMs: stepTimeout,
      signal,
      runChild,
      errorCodes: VERIFY_ERROR_CODES,
    })
    if (decoded.stderr.trim()) {
      checks.push({
        name: 'full-decode',
        status: 'failed',
        reason: DECODER_ERROR_RE.test(decoded.stderr) ? 'decoder_error' : 'process_error',
        details: sanitizeDetail(decoded.stderr, 'Decoder reported errors during full-stream decode.', filePath),
      })
    } else {
      const counts = [...decoded.stdout.matchAll(/^frame=(\d+)\s*$/gm)]
      decodedFrames = Number(counts.at(-1)?.[1] ?? 0)
      fullDecodePassed = decodedFrames > 0
      pushCheck(
        'full-decode',
        fullDecodePassed,
        fullDecodePassed
          ? `${decodedFrames} video frames and available audio streams decoded cleanly.`
          : 'No video frames decoded.',
        'no_frames',
      )
      if (fullDecodePassed && expected?.durationSec > 0 && fps > 0) {
        pushCheck(
          'decoded-duration',
          Math.abs(decodedFrames / fps - expected.durationSec) <= tolerance,
          `${decodedFrames} decoded frames (${(decodedFrames / fps).toFixed(3)}s); expected=${expected.durationSec}s.`,
        )
      }
    }
  } catch (error) {
    if (error?.code === 'canceled') throw error
    checks.push({
      name: 'full-decode',
      status: 'failed',
      reason: classifyFailureReason(error, 'full-decode'),
      details: sanitizeDetail(error?.message, 'Full-stream decode failed.', filePath),
    })
  }

  const maxSeekSec = Number.isFinite(videoDuration) && videoDuration > 0
    ? Math.max(0, videoDuration - Math.min(0.05, 0.5 / fps))
    : Math.max(0, (Math.max(decodedFrames, 1) - 1) / fps)
  const seekTargets = [
    ['seek-first', 0],
    ['seek-middle', decodedFrames > 1 ? Math.min(Math.floor(decodedFrames / 2) / fps, maxSeekSec) : 0],
    ['seek-last', decodedFrames > 1 ? Math.min((decodedFrames - 1) / fps, maxSeekSec) : 0],
  ]
  for (const [name, time] of seekTargets) {
    if (!fullDecodePassed && name !== 'seek-first') continue
    const safeTime = Number(Math.max(0, time).toFixed(6))
    try {
      const stepTimeout = remainingTimeoutMs()
      if (stepTimeout <= 0) {
        throw new ClipDomainError('export-verification-timeout', `Export verification budget exhausted before ${name}.`)
      }
      const sought = await runControlled({
        cmd: usable.ffmpeg,
        args: [
          '-hide_banner',
          '-loglevel', 'error',
          '-nostdin',
          '-xerror',
          '-err_detect', 'explode',
          '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
          '-ss', String(safeTime),
          '-i', filePath,
          '-map', '0:v:0',
          '-frames:v', '1',
          '-an',
          '-f', 'framemd5',
          'pipe:1',
        ],
        timeoutMs: stepTimeout,
        signal,
        runChild,
        errorCodes: VERIFY_ERROR_CODES,
      })
      if (sought.stderr.trim()) {
        checks.push({
          name,
          status: 'failed',
          reason: DECODER_ERROR_RE.test(sought.stderr) ? 'decoder_error' : 'process_error',
          details: sanitizeDetail(sought.stderr, `Seek decode at ${safeTime}s reported errors.`, filePath),
        })
      } else {
        pushCheck(
          name,
          FRAMEMD5_ROW_RE.test(sought.stdout),
          `Seek and decode frame check at ${safeTime}s.`,
          'no_frames',
        )
      }
    } catch (error) {
      if (error?.code === 'canceled') throw error
      checks.push({
        name,
        status: 'failed',
        reason: classifyFailureReason(error, name),
        details: sanitizeDetail(error?.message, `Seek decode failed at ${safeTime}s.`, filePath),
      })
    }
  }

  let actualSha256 = preSha256
  try {
    const reopened = await openRegularExportFile(filePath)
    try {
      actualSha256 = await hashOpenFile(reopened.fh, reopened.stat.size)
      const after = reopened.stat
      const unchanged = before.dev === after.dev
        && before.ino === after.ino
        && before.size === after.size
        && before.mtimeMs === after.mtimeMs
        && actualSha256 === preSha256
        && (!expectedSha256 || actualSha256 === expectedSha256)
      pushCheck(
        'unchanged-file',
        unchanged,
        unchanged
          ? 'File identity, size, modification time, and SHA-256 remained consistent across verification.'
          : 'File identity, metadata, or SHA-256 changed during verification.',
      )
    } finally {
      await reopened.fh.close().catch(() => {})
    }
  } catch (error) {
    if (error?.code === 'path-denied') throw error
    pushCheck(
      'unchanged-file',
      false,
      sanitizeDetail(error?.message, 'Could not re-verify exported MP4 integrity after decode.', filePath),
    )
  }

  return finish({
    sha256: actualSha256,
    videoCodec,
    pixelFormat,
    audioStreamCount: audio.length,
    audioCodecs,
    decodedFrames,
    ...(Number.isFinite(parsedFps) ? { fps: parsedFps } : {}),
  })
}
