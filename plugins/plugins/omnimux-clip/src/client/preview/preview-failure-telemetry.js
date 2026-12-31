/**
 * Deduplicated, rate-limited diagnostic logging when the Clip program preview
 * enters the user-visible unavailable state.
 *
 * Messages start with `[omnimux-clip] preview unavailable:` so they are never
 * suppressed by desktop `CLIENT_REPORTED` main-frame deduplication and persist
 * as renderer `error` records even when developer logging is off.
 */

const DEFAULT_COOLDOWN_MS = 5000
const DEFAULT_WINDOW_MS = 60000
const DEFAULT_MAX_PER_WINDOW = 10
const MAX_DETAIL_JSON_CHARS = 220
const MAX_ERROR_CHARS = 80
const MAX_CODECS = 4

function sanitizeCodecTag(raw) {
  if (typeof raw !== 'string') return null
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 24)
  return cleaned || null
}

function sanitizeToken(raw, fallback) {
  const cleaned = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32)
  return cleaned || fallback
}

function sanitizeErrorText(raw) {
  if (!raw) return null
  let text = String(raw).replace(/\s+/g, ' ').trim()
  if (!text) return null
  // Drop absolute filesystem paths and URLs so local usernames or queries never leave the renderer.
  text = text.replace(/(?:file:\/\/\/|[a-zA-Z]:\\|\/(?:Users|home|tmp|var|private|Volumes)\/)[^\s"'`,;)\]]+/g, '<path>')
  text = text.replace(/https?:\/\/[^\s"'`,;)\]]+/gi, '<url>')
  text = text.replace(/[^\x20-\x7e]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!text) return null
  return text.length > MAX_ERROR_CHARS ? text.slice(0, MAX_ERROR_CHARS) : text
}

function roundSec(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) return 0
  return Math.round(num * 100) / 100
}

export function collectActivePreviewFailureContext(tracks, playheadSec, getMediaItem) {
  const at = Number(playheadSec)
  const blobs = []
  const codecs = []
  const codecSet = new Set()
  let activeVisualClips = 0
  let activeVideoClips = 0
  let missingBlobClips = 0

  if (Array.isArray(tracks) && Number.isFinite(at)) {
    for (const track of tracks) {
      if (!track || track.hidden || !Array.isArray(track.clips)) continue
      for (const clip of track.clips) {
        if (!clip) continue
        const start = Number(clip.startTime)
        const duration = Number(clip.duration)
        if (!Number.isFinite(start) || !Number.isFinite(duration)) continue
        if (at < start || at >= start + duration) continue

        const media = typeof getMediaItem === 'function' ? getMediaItem(clip.mediaId) : undefined
        const type = media?.type
        const isVideo = type === 'video'
        const isImage = type === 'image'
        const isGraphics = type === 'graphics' || type === 'solid' || track.type === 'graphics'
        if (!isVideo && !isImage && !isGraphics) continue

        activeVisualClips += 1
        if (isVideo) activeVideoClips += 1
        if ((isVideo || isImage) && !media?.blob) missingBlobClips += 1

        if (isVideo && media?.blob && !blobs.includes(media.blob)) {
          blobs.push(media.blob)
        }
        if (isVideo && codecs.length < MAX_CODECS) {
          const tag = sanitizeCodecTag(media?.metadata?.codec)
          if (tag && !codecSet.has(tag)) {
            codecSet.add(tag)
            codecs.push(tag)
          }
        }
      }
    }
  }

  return {
    blobs,
    activeVisualClips,
    activeVideoClips,
    missingBlobClips,
    codecs,
  }
}

export function classifyPreviewFailureReason({ pausedError, explainedReason, missingBlobClips } = {}) {
  if (explainedReason) return 'undecodable-codec'
  if (Number(missingBlobClips) > 0) return 'media-blob-missing'
  if (pausedError) return 'paused-frame-error'
  return 'decode-returned-null'
}

export function formatPreviewFailureLog({
  failureKind,
  reasonCode,
  playheadSec,
  context,
  pausedError,
  hasReason,
} = {}) {
  const safeKind = sanitizeToken(failureKind, 'missing-frame-fallback')
  const safeReason = sanitizeToken(reasonCode, 'decode-returned-null')
  const codecs = Array.isArray(context?.codecs)
    ? context.codecs.map(sanitizeCodecTag).filter(Boolean).slice(0, MAX_CODECS)
    : []
  const detail = {
    playheadSec: roundSec(playheadSec),
    activeVisualClips: Math.max(0, Math.round(Number(context?.activeVisualClips) || 0)),
    activeVideoClips: Math.max(0, Math.round(Number(context?.activeVideoClips) || 0)),
    missingBlobClips: Math.max(0, Math.round(Number(context?.missingBlobClips) || 0)),
    codecs,
    hasReason: Boolean(hasReason),
  }
  const safeError = sanitizeErrorText(pausedError)
  if (safeError) detail.error = safeError

  let json = JSON.stringify(detail)
  if (json.length > MAX_DETAIL_JSON_CHARS && detail.error) {
    const overflow = json.length - MAX_DETAIL_JSON_CHARS
    const shortened = detail.error.slice(0, Math.max(0, detail.error.length - overflow))
    if (shortened) detail.error = shortened
    else delete detail.error
    json = JSON.stringify(detail)
  }
  if (json.length > MAX_DETAIL_JSON_CHARS && detail.codecs.length > 0) {
    detail.codecs = detail.codecs.slice(0, 1)
    json = JSON.stringify(detail)
  }

  return `[omnimux-clip] preview unavailable: ${safeKind} (${safeReason}) ${json}`
}

export function createPreviewFailureReporter({
  cooldownMs = DEFAULT_COOLDOWN_MS,
  windowMs = DEFAULT_WINDOW_MS,
  maxPerWindow = DEFAULT_MAX_PER_WINDOW,
  now = () => Date.now(),
  log = (...args) => console.error(...args),
} = {}) {
  const lastByKey = new Map()
  const recentTimestamps = []

  return {
    report(input = {}) {
      const ts = Number(now())
      const currentMs = Number.isFinite(ts) ? ts : Date.now()
      const projectId = String(input.projectId || 'default')
      const failureKind = sanitizeToken(input.failureKind, 'missing-frame-fallback')
      const context = input.context || {}
      const reasonCode = classifyPreviewFailureReason({
        pausedError: input.pausedError,
        explainedReason: input.explainedReason,
        missingBlobClips: context.missingBlobClips,
      })
      const playheadSec = roundSec(input.playheadSec)
      const playheadBucket = Math.round(playheadSec * 10)
      const key = `${projectId}|${failureKind}|${reasonCode}|${playheadBucket}`

      const prevAt = lastByKey.get(key)
      if (prevAt !== undefined && currentMs - prevAt < cooldownMs) {
        return { emitted: false, reason: 'cooldown', reasonCode, key }
      }

      while (recentTimestamps.length > 0 && currentMs - recentTimestamps[0] >= windowMs) {
        recentTimestamps.shift()
      }
      if (recentTimestamps.length >= maxPerWindow) {
        return { emitted: false, reason: 'rate-limited', reasonCode, key }
      }

      // Prune expired cooldown entries to keep the map bounded over long sessions.
      if (lastByKey.size > 64) {
        for (const [k, at] of lastByKey.entries()) {
          if (currentMs - at >= cooldownMs) lastByKey.delete(k)
        }
      }

      lastByKey.set(key, currentMs)
      recentTimestamps.push(currentMs)
      const message = formatPreviewFailureLog({
        failureKind,
        reasonCode,
        playheadSec,
        context,
        pausedError: input.pausedError,
        hasReason: Boolean(input.explainedReason),
      })
      if (typeof log === 'function') log(message)
      return { emitted: true, message, reasonCode, key }
    },
    reset() {
      lastByKey.clear()
      recentTimestamps.length = 0
    },
  }
}
