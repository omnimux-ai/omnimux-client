import { VideoError } from '../../errors.js'
import { parseProbeStdout } from '../frame-analysis.js'
import { resolveInputPath } from '../remote-media.js'

export const slug = 'video_audio_mix'
export const timeoutMs = 300_000
export const destKind = 'single'

export const MAX_SPEECH_TEMPO = 1.45
const DEFAULT_AUDIO_VOLUME = 1.0
const DEFAULT_BGM_VOLUME = 0.35
const DEFAULT_AUDIO_BITRATE = '192k'
const BITRATE_RE = /^\d{2,3}k$/i

const STRICT_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/

function parseStrictNumber(raw, label) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      throw new VideoError('video-invalid-input', `video_audio_mix ${label} must be a finite number`)
    }
    return raw
  }
  if (typeof raw === 'string' && STRICT_NUMBER_RE.test(raw)) {
    const n = Number(raw)
    if (Number.isFinite(n)) return n
  }
  throw new VideoError('video-invalid-input', `video_audio_mix ${label} must be a valid number`)
}

function validateNumberIn(raw, label, min, max, fallback) {
  if (raw === undefined || raw === null) return fallback
  const n = parseStrictNumber(raw, label)
  if (n < min || n > max) {
    throw new VideoError('video-invalid-input', `video_audio_mix ${label} must be finite in [${min}, ${max}]`)
  }
  return n
}

function parseStrictBoolean(raw, label, fallback) {
  if (raw === undefined || raw === null) return fallback
  if (typeof raw !== 'boolean') {
    throw new VideoError('video-invalid-input', `video_audio_mix ${label} must be a boolean`)
  }
  return raw
}

export function resolveAudioMixInput(input) {
  const src = input && typeof input === 'object' ? input : {}
  const videoUrl = String(src.videoUrl ?? '').trim()
  const audioUrl = String(src.audioUrl ?? '').trim()
  const rawBgm = src.bgmUrl
  const bgmUrl = rawBgm === undefined || rawBgm === null ? '' : String(rawBgm).trim()
  const audioVolume = validateNumberIn(src.audioVolume, 'audioVolume', 0, 3, DEFAULT_AUDIO_VOLUME)
  const bgmVolume = validateNumberIn(src.bgmVolume, 'bgmVolume', 0, 2, DEFAULT_BGM_VOLUME)
  const offsetSec = validateNumberIn(src.offsetSec, 'offsetSec', 0, 3600, 0)
  const fitDuration = parseStrictBoolean(src.fitDuration, 'fitDuration', true)
  const audioBitrate = src.audioBitrate === undefined || src.audioBitrate === null || String(src.audioBitrate).trim() === ''
    ? DEFAULT_AUDIO_BITRATE
    : String(src.audioBitrate).trim()
  if (!BITRATE_RE.test(audioBitrate)) {
    throw new VideoError('video-invalid-input', 'video_audio_mix audioBitrate must match e.g. 128k or 192k')
  }
  return {
    videoUrl,
    audioUrl,
    bgmUrl,
    audioVolume,
    bgmVolume,
    offsetSec,
    fitDuration,
    audioBitrate,
  }
}

export function validate(input) {
  const parsed = resolveAudioMixInput(input)
  if (!parsed.videoUrl) {
    throw new VideoError('video-invalid-input', 'video_audio_mix requires videoUrl')
  }
  if (!parsed.audioUrl) {
    throw new VideoError('video-invalid-input', 'video_audio_mix requires audioUrl')
  }
}

/**
 * Compute gentle speedup factor to fit dubbed speech inside remaining video duration.
 * Never slows down shorter speech and never exceeds `MAX_SPEECH_TEMPO` (1.45x).
 */
export function computeSpeechTempo(speechDuration, videoDuration, offsetSec = 0, fitDuration = true) {
  if (!fitDuration) return 1.0
  if (!Number.isFinite(speechDuration) || speechDuration <= 0) return 1.0
  if (!Number.isFinite(videoDuration) || videoDuration <= 0) return 1.0
  const safeOffset = Number.isFinite(offsetSec) && offsetSec > 0 ? offsetSec : 0
  const available = videoDuration - safeOffset
  if (available <= 0.05) return 1.0
  if (speechDuration <= available) return 1.0
  return Math.min(MAX_SPEECH_TEMPO, Math.round((speechDuration / available) * 1000) / 1000)
}

function formatNum(value) {
  return Number(value.toFixed(4)).toString()
}

/**
 * Pure FFmpeg argv builder for lossless video copy + speech/BGM muxing.
 */
export function buildAudioMixArgs({
  videoPath,
  audioPath,
  bgmPath = '',
  videoDuration,
  speechTempo = 1.0,
  audioVolume = DEFAULT_AUDIO_VOLUME,
  bgmVolume = DEFAULT_BGM_VOLUME,
  offsetSec = 0,
  audioBitrate = DEFAULT_AUDIO_BITRATE,
  dest,
}) {
  const args = ['-i', String(videoPath), '-i', String(audioPath)]
  if (bgmPath) {
    args.push('-i', String(bgmPath))
  }

  const speechChain = []
  if (speechTempo > 1.001) {
    speechChain.push(`atempo=${formatNum(Math.min(MAX_SPEECH_TEMPO, speechTempo))}`)
  }
  const offsetMs = Math.round(Math.max(0, offsetSec) * 1000)
  if (offsetMs > 0) {
    speechChain.push(`adelay=${offsetMs}|${offsetMs}`)
  }
  speechChain.push(`volume=${formatNum(audioVolume)}`)
  speechChain.push('aresample=async=1:first_pts=0')
  speechChain.push('aformat=sample_rates=48000:channel_layouts=stereo')
  speechChain.push('apad')

  const filterParts = [`[1:a:0]${speechChain.join(',')}[speech]`]
  let audioMap = '[speech]'
  if (bgmPath) {
    filterParts.push(
      `[2:a:0]volume=${formatNum(bgmVolume)},aresample=async=1:first_pts=0,aformat=sample_rates=48000:channel_layouts=stereo,apad[bgm]`,
    )
    filterParts.push('[speech][bgm]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]')
    audioMap = '[aout]'
  }

  args.push(
    '-filter_complex', filterParts.join(';'),
    '-map', '0:v:0',
    '-map', audioMap,
    '-c:v', 'copy',
    '-c:a', 'aac',
    '-b:a', String(audioBitrate),
  )
  if (Number.isFinite(videoDuration) && videoDuration > 0) {
    args.push('-t', formatNum(videoDuration))
  }
  args.push('-movflags', '+faststart', '-f', 'mp4', String(dest))
  return args
}

function parseStreamProbe(stdoutText, label) {
  let info = {}
  try {
    info = JSON.parse(parseProbeStdout(stdoutText) || '{}')
  } catch (err) {
    throw new VideoError('video-ffmpeg-failed', `video_audio_mix failed to parse ${label} probe JSON: ${err?.message || err}`)
  }
  const streams = Array.isArray(info.streams) ? info.streams : []
  const formatDur = Number(info?.format?.duration)
  const streamDur = streams.reduce((best, s) => {
    const d = Number(s?.duration)
    return Number.isFinite(d) && d > best ? d : best
  }, 0)
  const duration = Number.isFinite(formatDur) && formatDur > 0 ? formatDur : streamDur
  return { streams, duration }
}

/**
 * Execute lossless video copy + dubbed speech (+ optional BGM) mixdown.
 * @param {object} input
 * @param {{ dest: string, signal?: AbortSignal, addFile: (p: string) => void, runFprobe: (args: string[]) => Promise<unknown>, runFfmpeg: (args: string[]) => Promise<unknown> }} ctx
 */
export async function execute(input, ctx) {
  validate(input)
  const opts = resolveAudioMixInput(input)
  const videoPath = await resolveInputPath(opts.videoUrl, 'audio-mix-video', ctx)
  const audioPath = await resolveInputPath(opts.audioUrl, 'audio-mix-audio', ctx)
  const bgmPath = opts.bgmUrl ? await resolveInputPath(opts.bgmUrl, 'audio-mix-bgm', ctx) : ''

  const probeFlags = ['-show_entries', 'stream=codec_type,duration:format=duration', '-of', 'json']
  const videoProbe = parseStreamProbe(await ctx.runFprobe([...probeFlags, videoPath]), 'video')
  if (!videoProbe.streams.some((s) => s?.codec_type === 'video') || !(videoProbe.duration > 0)) {
    throw new VideoError('video-invalid-input', 'video_audio_mix videoUrl must contain a valid video stream with positive duration')
  }
  const audioProbe = parseStreamProbe(await ctx.runFprobe([...probeFlags, audioPath]), 'audio')
  if (!audioProbe.streams.some((s) => s?.codec_type === 'audio') || !(audioProbe.duration > 0)) {
    throw new VideoError('video-invalid-input', 'video_audio_mix audioUrl must contain a valid audio stream with positive duration')
  }

  let effectiveBgmPath = ''
  if (bgmPath) {
    const bgmProbe = parseStreamProbe(await ctx.runFprobe([...probeFlags, bgmPath]), 'bgm')
    if (!bgmProbe.streams.some((s) => s?.codec_type === 'audio')) {
      throw new VideoError('video-invalid-input', 'video_audio_mix bgmUrl must contain a valid audio stream')
    }
    effectiveBgmPath = bgmPath
  }

  if (ctx.signal?.aborted) {
    throw new VideoError('video-canceled', 'video_audio_mix canceled before muxing')
  }

  const speechTempo = computeSpeechTempo(
    audioProbe.duration,
    videoProbe.duration,
    opts.offsetSec,
    opts.fitDuration,
  )

  ctx.addFile(ctx.dest)
  await ctx.runFfmpeg(buildAudioMixArgs({
    videoPath,
    audioPath,
    bgmPath: effectiveBgmPath,
    videoDuration: videoProbe.duration,
    speechTempo,
    audioVolume: opts.audioVolume,
    bgmVolume: opts.bgmVolume,
    offsetSec: opts.offsetSec,
    audioBitrate: opts.audioBitrate,
    dest: ctx.dest,
  }))

  return {
    files: [{ path: ctx.dest, kind: 'video', meta: { format: 'mp4', hasBgm: Boolean(effectiveBgmPath) } }],
    result: {
      durationSeconds: Math.round(videoProbe.duration * 1000) / 1000,
      speechDurationSeconds: Math.round(audioProbe.duration * 1000) / 1000,
      speechTempo,
      hasBgm: Boolean(effectiveBgmPath),
      audioVolume: opts.audioVolume,
      bgmVolume: opts.bgmVolume,
      offsetSec: opts.offsetSec,
    },
  }
}
