import { VideoError } from '../../errors.js'
import { DEFAULT_MAX_RAW_STDOUT_BYTES } from '../ffmpeg.js'
import { resolveInputPath } from '../remote-media.js'
import { analyzeAudioPcm } from '../audio-math.js'
import * as probe from './probe.js'

export const slug = 'audio_analyze'
export const timeoutMs = 300_000
export const destKind = 'none'

const DEFAULT_SAMPLE_RATE = 22050
const DEFAULT_MAX_SECONDS = 180

function resolveSource(input) {
  const v = input && typeof input === 'object' ? input : {}
  return v.mediaUrl ?? v.videoUrl ?? v.audioUrl ?? ''
}

export function validate(input) {
  if (!String(resolveSource(input) || '').trim()) {
    throw new VideoError('video-invalid-input', 'audio_analyze requires mediaUrl / videoUrl / audioUrl')
  }
  if (input?.sampleRate !== undefined && input?.sampleRate !== null) {
    const sr = Number(input.sampleRate)
    if (!Number.isInteger(sr) || sr < 8000 || sr > 48000) {
      throw new VideoError('video-invalid-input', 'sampleRate must be an integer in [8000, 48000]')
    }
  }
  if (input?.maxSeconds !== undefined && input?.maxSeconds !== null) {
    const ms = Number(input.maxSeconds)
    if (!Number.isFinite(ms) || ms <= 0 || ms > 600) {
      throw new VideoError('video-invalid-input', 'maxSeconds must be finite in (0, 600]')
    }
  }
  if (input?.cuts !== undefined && input?.cuts !== null && !Array.isArray(input.cuts)) {
    throw new VideoError('video-invalid-input', 'cuts must be an array of timestamps in seconds')
  }
}

/**
 * Build FFmpeg args to decode mono f32le PCM directly to stdout pipe.
 */
export function buildPcmDecodeArgs(sourcePath, { sampleRate = DEFAULT_SAMPLE_RATE, maxSeconds = DEFAULT_MAX_SECONDS } = {}) {
  return [
    '-i', String(sourcePath),
    '-t', String(maxSeconds),
    '-vn',
    '-ac', '1',
    '-ar', String(sampleRate),
    '-f', 'f32le',
    'pipe:1',
  ]
}

/**
 * Execute pure-JS audio forensics without Python or external API calls.
 */
export async function execute(input, ctx) {
  validate(input)
  const sourcePath = await resolveInputPath(resolveSource(input), 'audio-analyze-input', ctx)
  const probeOut = await probe.execute({ mediaUrl: sourcePath }, ctx)
  const meta = probeOut.result
  const hasAudio = meta.codec_type === 'audio' || Boolean(meta.has_audio)
  if (!hasAudio) {
    return {
      files: [],
      result: {
        no_audio_stream: true,
        hasAudio: false,
        durationSeconds: meta.duration || 0,
      },
    }
  }

  const maxSeconds = Math.min(
    Number(input?.maxSeconds ?? DEFAULT_MAX_SECONDS),
    Math.floor((DEFAULT_MAX_RAW_STDOUT_BYTES * 0.5) / ((Number(input?.sampleRate ?? DEFAULT_SAMPLE_RATE)) * 4)),
  )
  const sampleRate = Number(input?.sampleRate ?? DEFAULT_SAMPLE_RATE)
  const effectiveMax = Math.max(1, maxSeconds)
  const degraded = []
  if (meta.duration > effectiveMax) degraded.push('audio-duration-capped')

  const args = buildPcmDecodeArgs(sourcePath, { sampleRate, maxSeconds: effectiveMax })
  const maxStdoutBytes = Math.min(DEFAULT_MAX_RAW_STDOUT_BYTES, Math.ceil((effectiveMax + 2) * sampleRate * 4))
  const { stdout } = await ctx.runFfmpegRaw(args, { maxStdoutBytes })
  const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout || '')
  const sampleCount = Math.floor(buf.length / 4)
  // Copy into aligned Float32Array so arbitrary Buffer byteOffset cannot throw RangeError.
  const aligned = buf.byteOffset % 4 === 0
    ? new Float32Array(buf.buffer, buf.byteOffset, sampleCount)
    : new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + sampleCount * 4))

  const analysis = analyzeAudioPcm(aligned, sampleRate, {
    cuts: Array.isArray(input?.cuts) ? input.cuts : [],
    durationSeconds: meta.duration > 0 ? Math.min(meta.duration, effectiveMax) : sampleCount / sampleRate,
    aigcDeclared: Boolean(input?.aigcDeclared ?? meta.forensic_tags?.aigc_declared),
    platformMusicTag: typeof input?.platformMusicTag === 'string' ? input.platformMusicTag : '',
  })

  return {
    files: [],
    result: {
      hasAudio: true,
      no_audio_stream: false,
      ...analysis,
      degraded,
    },
  }
}
