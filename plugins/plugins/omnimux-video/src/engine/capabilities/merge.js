import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { VideoError } from '../../errors.js'

export const slug = 'video_merge'
export const timeoutMs = 900_000
export const destKind = 'single'

const VALID_MERGE_MODES = new Set(['copy', 'auto', 'normalize'])

/** @param {object} input @returns {{ urls: string[], keepAudio: boolean, mode: 'copy' | 'auto' | 'normalize' }} */
export function resolveMergeInput(input) {
  const rawMode = input?.mode
  const mode = rawMode === 'auto' || rawMode === 'normalize' ? rawMode : 'copy'
  return {
    urls: Array.isArray(input?.videoUrls) ? input.videoUrls.map((u) => String(u)) : [],
    keepAudio: input?.keepAudio !== false,
    mode,
  }
}

export function validate(input) {
  const { urls } = resolveMergeInput(input)
  if (urls.length < 2) {
    throw new VideoError('video-invalid-input', 'video_merge requires at least 2 videoUrls')
  }
  if (input?.mode !== undefined && (typeof input.mode !== 'string' || !VALID_MERGE_MODES.has(input.mode))) {
    throw new VideoError('video-invalid-input', 'video_merge mode must be one of: copy, auto, normalize')
  }
}

/** Escape a path for concat demuxer `file '...'` lines. */
export function escapeConcatPath(path) {
  return String(path).replace(/\\/g, '\\\\').replace(/'/g, "'\\''")
}

/** Write the concat list file and return its path. @returns {Promise<string>} */
export async function writeConcatList(paths, listPath) {
  const lines = paths.map((p) => `file '${escapeConcatPath(p)}'`).join('\n') + '\n'
  await writeFile(listPath, lines, 'utf8')
  return listPath
}

/** Pure concat argv (`-c copy` on identical stream params). @param {string} listPath */
export function buildMergeArgs(listPath, { keepAudio = true, dest }) {
  const args = ['-f', 'concat', '-safe', '0', '-i', String(listPath), '-c', 'copy']
  if (keepAudio === false) args.push('-an')
  args.push('-movflags', '+faststart', String(dest))
  return args
}

/** ffprobe args to read one video stream's compatibility attributes. */
export function buildStreamProbeArgs(path) {
  return [
    '-select_streams', 'v:0',
    '-show_entries', 'stream=codec_name,width,height,pix_fmt',
    '-of', 'json',
    String(path),
  ]
}

/**
 * Compare probed stream descriptors; returns the first differing attribute
 * key (or 'count') or null when compatible.
 * @param {Array<Record<string, unknown> | null>} streams @param {unknown[]} urls
 */
export function incompatibilityKey(streams, urls) {
  if (streams.length !== urls.length) return 'count'
  const first = streams[0]
  if (!first) return 'codec_name'
  for (const key of ['codec_name', 'width', 'height', 'pix_fmt']) {
    for (const s of streams) {
      if (String(s?.[key]) !== String(first[key])) return key
    }
  }
  return null
}

/** ffprobe args to read full stream and duration metadata for auto/normalize merging. */
export function buildFullMergeProbeArgs(path) {
  return [
    '-show_entries', 'stream=codec_type,codec_name,profile,width,height,pix_fmt,time_base,r_frame_rate,avg_frame_rate,sample_rate,sample_fmt,channels,channel_layout,duration:stream_disposition=attached_pic:format=duration',
    '-of', 'json',
    String(path),
  ]
}

function parseRationalFps(raw) {
  if (typeof raw !== 'string') return 0
  const trimmed = raw.trim()
  if (!trimmed) return 0
  if (trimmed.includes('/')) {
    const [numStr, denStr] = trimmed.split('/')
    const num = Number(numStr)
    const den = Number(denStr)
    if (Number.isFinite(num) && Number.isFinite(den) && num > 0 && den > 0) {
      return num / den
    }
    return 0
  }
  const value = Number(trimmed)
  return Number.isFinite(value) && value > 0 ? value : 0
}

function evenDim(n) {
  const rounded = Math.max(2, Math.round(Number(n) || 0))
  return rounded % 2 === 0 ? rounded : rounded + 1
}

function clampFps(fps) {
  const raw = Number.isFinite(fps) && fps > 0 ? fps : 30
  return Number(Math.min(60, Math.max(15, raw)).toFixed(3))
}

function parsePositiveNumber(raw) {
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Parse ffprobe JSON output into normalized video/audio/duration descriptors.
 * @param {string} stdout
 */
export function parseMergeProbe(stdout) {
  let info
  try { info = JSON.parse(stdout) } catch { info = {} }
  const streams = Array.isArray(info?.streams) ? info.streams : []
  const videoStream = streams.find((s) => s?.codec_type === 'video' && s?.disposition?.attached_pic !== 1) ?? null
  const audioStream = streams.find((s) => s?.codec_type === 'audio') ?? null
  const fps = videoStream
    ? (parseRationalFps(videoStream.avg_frame_rate) || parseRationalFps(videoStream.r_frame_rate))
    : 0
  const durationSeconds =
    parsePositiveNumber(info?.format?.duration)
    || parsePositiveNumber(videoStream?.duration)
    || parsePositiveNumber(audioStream?.duration)

  return {
    video: videoStream
      ? {
          codec_name: String(videoStream.codec_name ?? ''),
          profile: String(videoStream.profile ?? ''),
          width: Number(videoStream.width) || 0,
          height: Number(videoStream.height) || 0,
          pix_fmt: String(videoStream.pix_fmt ?? ''),
          time_base: String(videoStream.time_base ?? ''),
          fps,
        }
      : null,
    audio: audioStream
      ? {
          codec_name: String(audioStream.codec_name ?? ''),
          sample_rate: Number(audioStream.sample_rate) || 0,
          sample_fmt: String(audioStream.sample_fmt ?? ''),
          channels: Number(audioStream.channels) || 0,
          channel_layout: String(audioStream.channel_layout ?? ''),
        }
      : null,
    durationSeconds,
  }
}

/**
 * Compare full probes for copy-compatibility in `auto` mode.
 * Returns the first mismatch key or null when direct stream copy is safe.
 */
export function findAutoMergeMismatch(probes, keepAudio = true) {
  if (!Array.isArray(probes) || probes.length < 2) return 'count'
  if (probes.some((p) => !p?.video)) return 'video_missing'
  const firstVideo = probes[0].video
  for (const key of ['codec_name', 'width', 'height', 'pix_fmt']) {
    for (const p of probes) {
      if (String(p.video[key]) !== String(firstVideo[key])) return key
    }
  }
  for (const key of ['profile', 'time_base']) {
    if (probes.some((p) => String(p.video[key] || '') !== String(firstVideo[key] || ''))) {
      return key
    }
  }
  const hasAnyFps = probes.some((p) => Number.isFinite(p.video.fps) && p.video.fps > 0)
  const hasMissingFps = probes.some((p) => !Number.isFinite(p.video.fps) || p.video.fps <= 0)
  if (hasAnyFps && hasMissingFps) return 'fps'
  if (hasAnyFps) {
    for (const p of probes) {
      if (Math.abs(p.video.fps - firstVideo.fps) > 0.05) return 'fps'
    }
  }
  if (keepAudio) {
    const audioPresence = probes.map((p) => Boolean(p.audio))
    if (audioPresence.some(Boolean) && audioPresence.some((has) => !has)) {
      return 'audio_presence'
    }
    if (audioPresence.every(Boolean)) {
      const firstAudio = probes[0].audio
      for (const p of probes) {
        if (String(p.audio.codec_name) !== String(firstAudio.codec_name)) return 'audio_codec'
        if (Number(p.audio.sample_rate) !== Number(firstAudio.sample_rate)) return 'audio_sample_rate'
        if (Number(p.audio.channels) !== Number(firstAudio.channels)) return 'audio_channels'
        if (String(p.audio.sample_fmt || '') !== String(firstAudio.sample_fmt || '')) return 'audio_sample_fmt'
        if (String(p.audio.channel_layout || '') !== String(firstAudio.channel_layout || '')) return 'audio_channel_layout'
      }
    }
  }
  return null
}

/**
 * Build single-pass ffmpeg filter_complex argv to normalize heterogeneous clips
 * onto a unified canvas/fps and synthesize silence for mute clips when needed.
 */
export function buildNormalizeMergeArgs(locals, probes, { width, height, fps, outputAudio, dest }) {
  const args = []
  for (const localPath of locals) {
    args.push('-i', String(localPath))
  }
  const filters = []
  const concatInputs = []
  for (let i = 0; i < locals.length; i += 1) {
    filters.push(
      `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${fps},format=yuv420p[v${i}]`,
    )
    if (outputAudio) {
      if (probes[i]?.audio) {
        filters.push(
          `[${i}:a]aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[a${i}]`,
        )
      } else {
        const clipDur = Math.max(0.01, Number(probes[i]?.durationSeconds) || 0.01).toFixed(4)
        filters.push(
          `anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:${clipDur},asetpts=N/SR/TB[a${i}]`,
        )
      }
      concatInputs.push(`[v${i}][a${i}]`)
    } else {
      concatInputs.push(`[v${i}]`)
    }
  }
  if (outputAudio) {
    filters.push(`${concatInputs.join('')}concat=n=${locals.length}:v=1:a=1[vout][aout]`)
    args.push(
      '-filter_complex', filters.join(';'),
      '-map', '[vout]',
      '-map', '[aout]',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k',
      '-movflags', '+faststart',
      String(dest),
    )
  } else {
    filters.push(`${concatInputs.join('')}concat=n=${locals.length}:v=1:a=0[vout]`)
    args.push(
      '-filter_complex', filters.join(';'),
      '-map', '[vout]',
      '-an',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      String(dest),
    )
  }
  return args
}

/**
 * Execute merge. Materialises any streaming inputs to local tmp files,
 * ffprobes each, fail-fasts on incompatible streams in `copy` mode, or
 * auto-normalizes heterogeneous inputs in `auto`/`normalize` modes.
 *
 * @param {object} input
 * @param {{ dest: string, tmpDir: string, materialize: (url: string, label: string) => Promise<string>, runFprobe: (args: string[]) => Promise<string>, runFfmpeg: (args: string[]) => Promise<unknown> }} ctx
 */
export async function execute(input, ctx) {
  validate(input)
  const { urls, keepAudio, mode } = resolveMergeInput(input)
  const locals = []
  for (let i = 0; i < urls.length; i += 1) {
    locals.push(await ctx.materialize(urls[i], `merge-${i}.mp4`))
  }

  if (mode === 'copy') {
    const streams = []
    for (const path of locals) {
      const stdout = await ctx.runFprobe(buildStreamProbeArgs(path))
      let info
      try { info = JSON.parse(stdout) } catch { info = { streams: [] } }
      streams.push(Array.isArray(info.streams) && info.streams[0] ? info.streams[0] : null)
    }
    const badKey = incompatibilityKey(streams, locals)
    if (badKey !== null) {
      throw new VideoError(
        'video-incompatible-streams',
        `merge inputs are not compatible (mismatch on '${badKey}'); transcode all inputs to identical codec/size/pix_fmt first`,
        { hint: 'Re-encode inputs to the same codec/resolution (e.g. via video_trim / a first pass) before concatenating' },
      )
    }
    const listPath = join(ctx.tmpDir, 'concat-list.txt')
    await writeConcatList(locals, listPath)
    ctx.addFile(ctx.dest)
    await ctx.runFfmpeg(buildMergeArgs(listPath, { keepAudio, dest: ctx.dest }))
    return {
      files: [{ path: ctx.dest, kind: 'video', meta: {} }],
      result: { appliedMode: 'copy', normalized: false, clipCount: locals.length, keepAudio },
    }
  }

  const probes = []
  for (const path of locals) {
    const stdout = await ctx.runFprobe(buildFullMergeProbeArgs(path))
    probes.push(parseMergeProbe(stdout))
  }
  if (probes.some((p) => !p.video || p.video.width <= 0 || p.video.height <= 0)) {
    throw new VideoError('video-invalid-input', 'video_merge requires every input to contain a valid video stream')
  }

  const mismatch = findAutoMergeMismatch(probes, keepAudio)
  const hasAnyAudio = probes.some((p) => Boolean(p.audio))
  const outputAudio = keepAudio && hasAnyAudio
  const totalDuration = probes.reduce((sum, p) => sum + (p.durationSeconds > 0 ? p.durationSeconds : 0), 0)

  if (mode === 'auto' && mismatch === null) {
    const listPath = join(ctx.tmpDir, 'concat-list.txt')
    await writeConcatList(locals, listPath)
    ctx.addFile(ctx.dest)
    await ctx.runFfmpeg(buildMergeArgs(listPath, { keepAudio: outputAudio, dest: ctx.dest }))
    const first = probes[0].video
    return {
      files: [{ path: ctx.dest, kind: 'video', meta: { width: first.width, height: first.height, durationSeconds: totalDuration } }],
      result: {
        appliedMode: 'copy',
        normalized: false,
        clipCount: locals.length,
        width: first.width,
        height: first.height,
        fps: first.fps,
        durationSeconds: Number(totalDuration.toFixed(3)),
        hasAudio: outputAudio,
      },
    }
  }

  if (outputAudio && probes.some((p) => !p.audio && p.durationSeconds <= 0)) {
    throw new VideoError('video-invalid-input', 'cannot synthesize silence for clip without readable duration')
  }

  const targetW = evenDim(probes[0].video.width)
  const targetH = evenDim(probes[0].video.height)
  const targetFps = clampFps(probes[0].video.fps)
  ctx.addFile(ctx.dest)
  await ctx.runFfmpeg(buildNormalizeMergeArgs(locals, probes, {
    width: targetW,
    height: targetH,
    fps: targetFps,
    outputAudio,
    dest: ctx.dest,
  }))
  return {
    files: [{ path: ctx.dest, kind: 'video', meta: { width: targetW, height: targetH, durationSeconds: totalDuration } }],
    result: {
      appliedMode: 'reencode',
      normalized: true,
      mismatchReason: mismatch ?? 'forced',
      clipCount: locals.length,
      width: targetW,
      height: targetH,
      fps: targetFps,
      durationSeconds: Number(totalDuration.toFixed(3)),
      hasAudio: outputAudio,
    },
  }
}