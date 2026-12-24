import { mkdir, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { VideoError } from '../../errors.js'
import { resolveInputPath } from '../remote-media.js'
import { computeThumbDims, decodeSmallFrames, probeVideoStream } from '../frame-analysis.js'
import { scoreFramePairsDiff } from '../forensics-math.js'

export const slug = 'video_compare'
export const timeoutMs = 900_000
export const destKind = 'single'

const VALID_MODES = new Set(['compare', 'reveal_slowmo'])
const VALID_LAYOUTS = new Set(['side_by_side', 'top_bottom'])
const VALID_AUDIO_SOURCES = new Set(['original', 'remake', 'none'])
const VALID_DURATION_MODES = new Set(['shortest', 'longest'])

function even(n) {
  const v = Math.max(2, Math.round(n))
  return v % 2 === 0 ? v : v + 1
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

function requireFiniteNumber(val, key, min, max) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') {
    throw new VideoError('video-invalid-input', `${key} must be a finite number in [${min}, ${max}]`)
  }
  const n = Number(val)
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new VideoError('video-invalid-input', `${key} must be finite in [${min}, ${max}]`)
  }
  return n
}

function validateSafeLocalDestPath(rawPath, key) {
  if (typeof rawPath !== 'string') {
    throw new VideoError('video-invalid-input', `${key} must be a non-empty string path`)
  }
  const trimmed = rawPath.trim()
  // eslint-disable-next-line no-control-regex
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new VideoError('video-invalid-input', `${key} contains invalid control characters or is empty`)
  }
  if (trimmed.startsWith('-')) {
    throw new VideoError('video-invalid-input', `${key} must not start with '-'`)
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^[a-z]:[\\/]/i.test(trimmed)) {
    throw new VideoError('video-invalid-input', `${key} must be a local file path, not a URI or protocol`)
  }
  if (!isAbsolute(trimmed)) {
    throw new VideoError('video-invalid-input', `${key} must be an absolute local path`)
  }
  return trimmed
}

export function validate(input) {
  const mode = input?.mode ?? 'compare'
  if (!VALID_MODES.has(mode)) {
    throw new VideoError('video-invalid-input', 'mode must be "compare" or "reveal_slowmo"')
  }
  if (!String(input?.originalUrl || '').trim()) {
    throw new VideoError('video-invalid-input', 'video_compare requires originalUrl')
  }

  if (mode === 'reveal_slowmo') {
    const start = requireFiniteNumber(input?.revealStartSeconds, 'revealStartSeconds', 0, 86400)
    const end = requireFiniteNumber(input?.revealEndSeconds, 'revealEndSeconds', 0.001, 86400)
    if (end <= start) {
      throw new VideoError('video-invalid-input', 'reveal_slowmo requires 0 <= revealStartSeconds < revealEndSeconds')
    }
    if (end - start > 10) {
      throw new VideoError('video-invalid-input', 'reveal_slowmo span (revealEndSeconds - revealStartSeconds) must be <= 10s')
    }
    for (const [key, min, max] of [
      ['leadInSeconds', 0, 10],
      ['reactionSeconds', 0, 10],
      ['frameHoldSeconds', 0.05, 1.0],
      ['freezeSeconds', 0, 5],
      ['zoomFactor', 1.0, 2.5],
      ['focusX', 0, 1],
      ['focusY', 0, 1],
      ['fps', 1, 60],
    ]) {
      if (input?.[key] !== undefined && input?.[key] !== null) {
        requireFiniteNumber(input[key], key, min, max)
      }
    }
    return
  }

  if (!String(input?.remakeUrl || '').trim()) {
    throw new VideoError('video-invalid-input', 'video_compare requires remakeUrl')
  }
  if (input?.worstFrameDest !== undefined && input?.worstFrameDest !== null && input?.worstFrameDest !== '') {
    validateSafeLocalDestPath(input.worstFrameDest, 'worstFrameDest')
  }
  const layout = input?.layout ?? 'side_by_side'
  if (!VALID_LAYOUTS.has(layout)) {
    throw new VideoError('video-invalid-input', 'layout must be "side_by_side" or "top_bottom"')
  }
  const audioSource = input?.audioSource ?? 'original'
  if (!VALID_AUDIO_SOURCES.has(audioSource)) {
    throw new VideoError('video-invalid-input', 'audioSource must be "original", "remake", or "none"')
  }
  const durationMode = input?.durationMode ?? 'shortest'
  if (!VALID_DURATION_MODES.has(durationMode)) {
    throw new VideoError('video-invalid-input', 'durationMode must be "shortest" or "longest"')
  }
  for (const key of ['height', 'width']) {
    if (input?.[key] !== undefined && input?.[key] !== null) {
      const v = Number(input[key])
      if (!Number.isFinite(v) || v < 16 || v > 7680) {
        throw new VideoError('video-invalid-input', `${key} must be finite in [16, 7680]`)
      }
    }
  }
  if (input?.fps !== undefined && input?.fps !== null) {
    const v = Number(input.fps)
    if (!Number.isFinite(v) || v < 1 || v > 120) {
      throw new VideoError('video-invalid-input', 'fps must be finite in [1, 120]')
    }
  }
  if (input?.maxDurationSeconds !== undefined && input?.maxDurationSeconds !== null) {
    const v = Number(input.maxDurationSeconds)
    if (!Number.isFinite(v) || v <= 0) {
      throw new VideoError('video-invalid-input', 'maxDurationSeconds must be finite > 0')
    }
  }
  if (input?.segmentSeconds !== undefined && input?.segmentSeconds !== null) {
    const v = Number(input.segmentSeconds)
    if (!Number.isFinite(v) || v < 0.25 || v > 30) {
      throw new VideoError('video-invalid-input', 'segmentSeconds must be finite in [0.25, 30]')
    }
  }
}

/** Strip control chars/newlines and cap length for overlay labels. */
export function sanitizeCompareLabel(label, fallback) {
  // eslint-disable-next-line no-control-regex
  const cleaned = String(label ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  return (cleaned || fallback).slice(0, 32)
}

/**
 * Escape label text for FFmpeg `drawtext=text='...':expansion=none` inside a single-quoted
 * filtergraph literal.
 */
export function escapeDrawtextText(text) {
  return String(text)
    .replace(/\\/g, '\\\\\\\\')
    .replace(/:/g, '\\:')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/'/g, "'\\\\\\''")
}

/** True when FFmpeg failed because `drawtext` / libfreetype is unavailable. */
export function isDrawtextMissing(error) {
  const text = `${String(error?.message ?? '')} ${String(error?.stderrTail ?? '')}`
  return /No such filter:\s*'drawtext'|Error initializing filter 'drawtext'|Filter not found/i.test(text)
}

/**
 * Pure argv for side-by-side or top-bottom comparison video.
 */
export function buildCompareArgs(originalPath, remakePath, {
  layout = 'side_by_side',
  height = 720,
  width = 720,
  fps = 30,
  audioSource = 'original',
  durationMode = 'shortest',
  durationSeconds = 0,
  originalLabel = 'original',
  remakeLabel = 'remake',
  showLabels = true,
  dest,
}) {
  const scaleA = layout === 'top_bottom' ? `scale=${even(width)}:-2` : `scale=-2:${even(height)}`
  const scaleB = layout === 'top_bottom' ? `scale=${even(width)}:-2` : `scale=-2:${even(height)}`
  const stackFilter = layout === 'top_bottom' ? 'vstack=inputs=2' : 'hstack=inputs=2'
  const labelA = showLabels
    ? `,drawtext=text='${escapeDrawtextText(sanitizeCompareLabel(originalLabel, 'original'))}':expansion=none:x=10:y=10:fontcolor=white:box=1:boxcolor=black@0.5`
    : ''
  const labelB = showLabels
    ? `,drawtext=text='${escapeDrawtextText(sanitizeCompareLabel(remakeLabel, 'remake'))}':expansion=none:x=10:y=10:fontcolor=white:box=1:boxcolor=black@0.5`
    : ''
  const padPart = durationMode === 'longest' && durationSeconds > 0
    ? `,tpad=stop_mode=clone:stop_duration=${(durationSeconds + 0.5).toFixed(3)},trim=duration=${durationSeconds.toFixed(6)},setpts=PTS-STARTPTS`
    : ''

  const fc = [
    `[0:v]${scaleA},setsar=1,fps=${fps}${padPart}${labelA}[a]`,
    `[1:v]${scaleB},setsar=1,fps=${fps}${padPart}${labelB}[b]`,
    `[a][b]${stackFilter}[v]`,
  ].join(';')

  const args = ['-i', String(originalPath), '-i', String(remakePath), '-filter_complex', fc, '-map', '[v]']
  if (audioSource === 'original') {
    args.push('-map', '0:a?', '-c:a', 'aac')
  } else if (audioSource === 'remake') {
    args.push('-map', '1:a?', '-c:a', 'aac')
  } else {
    args.push('-an')
  }
  if (durationSeconds > 0) {
    args.push('-t', durationSeconds.toFixed(6))
  } else if (durationMode === 'shortest') {
    args.push('-shortest')
  }
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', String(dest))
  return args
}

/**
 * Pure argv for building a reveal slow-motion clip:
 * 1x lead-in -> zoomed slowed reveal (frameHoldSeconds per source frame) -> peak freeze -> 1x reaction.
 */
export function buildRevealSlowmoArgs(originalPath, {
  width,
  height,
  srcFps,
  fps,
  duration,
  revealStartSeconds,
  revealEndSeconds,
  leadInSeconds = 1.0,
  reactionSeconds = 1.0,
  frameHoldSeconds = 0.2,
  freezeSeconds = 0.8,
  zoomFactor = 1.25,
  focusX = 0.5,
  focusY = 0.5,
  dest,
}) {
  const safeDur = duration > 0 ? duration : revealEndSeconds + reactionSeconds
  const leadStart = Math.max(0, revealStartSeconds - leadInSeconds)
  const leadEnd = revealStartSeconds
  const reactStart = revealEndSeconds
  const reactEnd = Math.min(safeDur, revealEndSeconds + reactionSeconds)
  const slowFactor = Math.max(1, srcFps * frameHoldSeconds)

  const outW = even(width)
  const outH = even(height)
  const cropW = even(Math.max(16, Math.round(outW / zoomFactor)))
  const cropH = even(Math.max(16, Math.round(outH / zoomFactor)))
  const cropX = Math.round(clamp(focusX * outW - cropW / 2, 0, Math.max(0, outW - cropW)))
  const cropY = Math.round(clamp(focusY * outH - cropH / 2, 0, Math.max(0, outH - cropH)))
  const zoomFilter = zoomFactor > 1.01
    ? `crop=${cropW}:${cropH}:${cropX}:${cropY},scale=${outW}:${outH}:flags=bicubic,`
    : ''

  const chains = []
  const concatInputs = []
  let idx = 0

  const addLead = leadEnd - leadStart > 0.05
  if (addLead) {
    chains.push(`[0:v]trim=start=${leadStart.toFixed(3)}:end=${leadEnd.toFixed(3)},setpts=PTS-STARTPTS,scale=${outW}:${outH},setsar=1,fps=${fps}[s${idx}]`)
    concatInputs.push(`[s${idx}]`)
    idx += 1
  }

  // Slowed zoomed reveal section
  chains.push(`[0:v]trim=start=${revealStartSeconds.toFixed(3)}:end=${revealEndSeconds.toFixed(3)},setpts=${slowFactor.toFixed(4)}*(PTS-STARTPTS),scale=${outW}:${outH},${zoomFilter}setsar=1,fps=${fps}[s${idx}]`)
  concatInputs.push(`[s${idx}]`)
  idx += 1

  if (freezeSeconds > 0.05) {
    // Use a generous window before revealEndSeconds so VFR clips still yield a freeze frame.
    const freezeAt = Math.max(revealStartSeconds, revealEndSeconds - Math.max(0.15, 2 / Math.max(1, srcFps)))
    chains.push(`[0:v]trim=start=${freezeAt.toFixed(3)}:end=${revealEndSeconds.toFixed(3)},setpts=PTS-STARTPTS,scale=${outW}:${outH},${zoomFilter}setsar=1,tpad=stop_mode=clone:stop_duration=${freezeSeconds.toFixed(3)},trim=duration=${freezeSeconds.toFixed(3)},fps=${fps}[s${idx}]`)
    concatInputs.push(`[s${idx}]`)
    idx += 1
  }

  const addReact = reactEnd - reactStart > 0.05
  if (addReact) {
    chains.push(`[0:v]trim=start=${reactStart.toFixed(3)}:end=${reactEnd.toFixed(3)},setpts=PTS-STARTPTS,scale=${outW}:${outH},setsar=1,fps=${fps}[s${idx}]`)
    concatInputs.push(`[s${idx}]`)
    idx += 1
  }

  chains.push(`${concatInputs.join('')}concat=n=${concatInputs.length}:v=1:a=0[v]`)

  return [
    '-i', String(originalPath),
    '-filter_complex', chains.join(';'),
    '-map', '[v]',
    '-an',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    String(dest),
  ]
}

async function executeRevealSlowmo(input, ctx) {
  const localOrig = await resolveInputPath(input.originalUrl, 'compare-reveal-src', ctx)
  const info = await probeVideoStream(localOrig, ctx)
  const srcFps = info.fps > 0 ? info.fps : 30
  const fps = input.fps !== undefined && input.fps !== null ? Number(input.fps) : Math.min(srcFps, 30)
  const width = even(info.width > 0 ? info.width : 720)
  const height = even(info.height > 0 ? info.height : 1280)
  const revealStartSeconds = Number(input.revealStartSeconds)
  const revealEndSeconds = info.duration > 0
    ? Math.min(Number(input.revealEndSeconds), info.duration)
    : Number(input.revealEndSeconds)
  if (revealEndSeconds <= revealStartSeconds) {
    throw new VideoError('video-invalid-input', 'reveal_slowmo revealStartSeconds exceeds video duration')
  }
  const leadInSeconds = Number(input.leadInSeconds ?? 1.0)
  const reactionSeconds = Number(input.reactionSeconds ?? 1.0)
  const frameHoldSeconds = Number(input.frameHoldSeconds ?? 0.2)
  const freezeSeconds = Number(input.freezeSeconds ?? 0.8)
  const zoomFactor = Number(input.zoomFactor ?? 1.25)
  const focusX = Number(input.focusX ?? 0.5)
  const focusY = Number(input.focusY ?? 0.5)

  ctx.addFile(ctx.dest)
  await ctx.runFfmpeg(buildRevealSlowmoArgs(localOrig, {
    width,
    height,
    srcFps,
    fps,
    duration: info.duration,
    revealStartSeconds,
    revealEndSeconds,
    leadInSeconds,
    reactionSeconds,
    frameHoldSeconds,
    freezeSeconds,
    zoomFactor,
    focusX,
    focusY,
    dest: ctx.dest,
  }))

  const round3 = (v) => Math.round(v * 1000) / 1000
  const slowedDur = (revealEndSeconds - revealStartSeconds) * Math.max(1, srcFps * frameHoldSeconds)
  const estimatedTotal = Math.min(revealStartSeconds, leadInSeconds) + slowedDur + freezeSeconds + Math.min(Math.max(0, (info.duration || revealEndSeconds) - revealEndSeconds), reactionSeconds)

  return {
    files: [{ path: ctx.dest, kind: 'video', meta: { mode: 'reveal_slowmo', width, height, fps: round3(fps) } }],
    result: {
      mode: 'reveal_slowmo',
      revealStartSeconds: round3(revealStartSeconds),
      revealEndSeconds: round3(revealEndSeconds),
      frameHoldSeconds: round3(frameHoldSeconds),
      freezeSeconds: round3(freezeSeconds),
      zoomFactor: round3(zoomFactor),
      estimatedDurationSeconds: round3(estimatedTotal),
      degraded: [],
    },
  }
}

/**
 * Execute comparison video export (side_by_side or top_bottom) with drawtext fallback,
 * optional visual diff scoring + worst-frame extraction, or reveal_slowmo mode.
 */
export async function execute(input, ctx) {
  validate(input)
  if ((input.mode ?? 'compare') === 'reveal_slowmo') {
    return executeRevealSlowmo(input, ctx)
  }

  const localOrig = await resolveInputPath(input.originalUrl, 'compare-original', ctx)
  const localRemake = await resolveInputPath(input.remakeUrl, 'compare-remake', ctx)
  const origInfo = await probeVideoStream(localOrig, ctx)
  const remakeInfo = await probeVideoStream(localRemake, ctx)

  const layout = input.layout ?? 'side_by_side'
  const audioSource = input.audioSource ?? 'original'
  const durationMode = input.durationMode ?? 'shortest'
  const fps = input.fps !== undefined && input.fps !== null ? Number(input.fps) : Math.min(origInfo.fps || 30, 60)
  const defaultHeight = origInfo.height > 0 ? Math.min(720, origInfo.height) : 720
  const defaultWidth = origInfo.width > 0 ? Math.min(720, origInfo.width) : 720
  const height = even(Number(input.height ?? defaultHeight))
  const width = even(Number(input.width ?? defaultWidth))

  const origDur = origInfo.duration || 0
  const remakeDur = remakeInfo.duration || 0
  let outDur = 0
  if (origDur > 0 && remakeDur > 0) {
    outDur = durationMode === 'longest' ? Math.max(origDur, remakeDur) : Math.min(origDur, remakeDur)
  } else {
    outDur = origDur || remakeDur
  }
  if (input.maxDurationSeconds !== undefined && input.maxDurationSeconds !== null) {
    const cap = Number(input.maxDurationSeconds)
    outDur = outDur > 0 ? Math.min(outDur, cap) : cap
  }

  const wantLabels = input.showLabels !== false
  const degraded = []
  let labelsApplied = wantLabels
  ctx.addFile(ctx.dest)

  if (wantLabels) {
    try {
      await ctx.runFfmpeg(buildCompareArgs(localOrig, localRemake, {
        layout,
        height,
        width,
        fps,
        audioSource,
        durationMode,
        durationSeconds: outDur,
        originalLabel: input.originalLabel,
        remakeLabel: input.remakeLabel,
        showLabels: true,
        dest: ctx.dest,
      }))
    } catch (error) {
      if ((error instanceof VideoError && (error.code === 'video-canceled' || error.code === 'video-timeout')) || !isDrawtextMissing(error)) {
        throw error
      }
      degraded.push('drawtext-missing')
      labelsApplied = false
      await ctx.runFfmpeg(buildCompareArgs(localOrig, localRemake, {
        layout,
        height,
        width,
        fps,
        audioSource,
        durationMode,
        durationSeconds: outDur,
        showLabels: false,
        dest: ctx.dest,
      }))
    }
  } else {
    await ctx.runFfmpeg(buildCompareArgs(localOrig, localRemake, {
      layout,
      height,
      width,
      fps,
      audioSource,
      durationMode,
      durationSeconds: outDur,
      showLabels: false,
      dest: ctx.dest,
    }))
  }

  const round3 = (v) => Math.round(v * 1000) / 1000
  const files = [{ path: ctx.dest, kind: 'video', meta: { layout, durationSeconds: round3(outDur) } }]
  let diffScore = null

  const worstFrameDestRaw = typeof input.worstFrameDest === 'string' && input.worstFrameDest.trim()
    ? validateSafeLocalDestPath(input.worstFrameDest, 'worstFrameDest')
    : ''
  if (worstFrameDestRaw && resolve(worstFrameDestRaw) === resolve(ctx.dest)) {
    throw new VideoError('video-invalid-input', 'worstFrameDest must differ from dest')
  }

  if (input.scoreDiff === true && typeof ctx.runFfmpegRaw === 'function') {
    const analysisFps = Math.min(origInfo.fps > 0 ? origInfo.fps : 12, 12)
    const dims = computeThumbDims(origInfo.width || width, origInfo.height || height, 96, 'width')
    const scoreDur = origDur > 0 && remakeDur > 0 ? Math.min(origDur, remakeDur, 120) : Math.min(outDur || 120, 120)
    const maxFrames = Math.max(4, Math.min(1440, Math.ceil(scoreDur * analysisFps)))
    try {
      const origGray = await decodeSmallFrames(localOrig, {
        width: dims.width,
        height: dims.height,
        fps: analysisFps,
        durationSeconds: scoreDur > 0 ? scoreDur : undefined,
        maxFrames,
        pixFmt: 'gray',
      }, ctx)
      const remakeGray = await decodeSmallFrames(localRemake, {
        width: dims.width,
        height: dims.height,
        fps: analysisFps,
        durationSeconds: scoreDur > 0 ? scoreDur : undefined,
        maxFrames,
        pixFmt: 'gray',
      }, ctx)
      diffScore = scoreFramePairsDiff(origGray, remakeGray, dims.width, dims.height, analysisFps, {
        segmentSeconds: Number(input.segmentSeconds ?? 2.0),
        shots: Array.isArray(input.shots) ? input.shots : undefined,
      })
    } catch (error) {
      if (error instanceof VideoError && (error.code === 'video-canceled' || error.code === 'video-timeout')) {
        throw error
      }
      diffScore = null
      degraded.push('diff-score-failed')
    }

    if (diffScore && worstFrameDestRaw) {
      await mkdir(dirname(worstFrameDestRaw), { recursive: true })
      ctx.addFile(worstFrameDestRaw)
      const worstTime = diffScore.worstTimeSeconds
      const stackFilter = layout === 'top_bottom' ? 'vstack=inputs=2' : 'hstack=inputs=2'
      const scaleA = layout === 'top_bottom' ? `scale=${width}:-2` : `scale=-2:${height}`
      const fc = `[0:v]${scaleA},setsar=1[a];[1:v]${scaleA},setsar=1[b];[a][b]${stackFilter}[v]`
      try {
        await ctx.runFfmpeg([
          '-ss', String(worstTime), '-i', localOrig,
          '-ss', String(worstTime), '-i', localRemake,
          '-filter_complex', fc, '-map', '[v]', '-frames:v', '1', '-q:v', '2',
          worstFrameDestRaw,
        ])
        files.push({
          path: worstFrameDestRaw,
          kind: 'image',
          meta: { role: 'worst-frame-diff', timeSeconds: worstTime, similarity: diffScore.minSimilarity },
        })
      } catch (error) {
        await unlink(worstFrameDestRaw).catch(() => {})
        if (error instanceof VideoError && (error.code === 'video-canceled' || error.code === 'video-timeout')) {
          throw error
        }
        degraded.push('worst-frame-extract-failed')
      }
    }
  }

  return {
    files,
    result: {
      layout,
      audioSource,
      durationMode,
      originalDurationSeconds: round3(origDur),
      remakeDurationSeconds: round3(remakeDur),
      durationSeconds: round3(outDur),
      labelsApplied,
      ...(diffScore ? { diffScore } : {}),
      degraded,
    },
  }
}
