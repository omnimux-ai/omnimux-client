import { ClipDomainError } from '../errors.js'
import { diagnoseNativeProject } from './nativeProjectDiagnostics.js'
import { analyzeProjectTranscript } from './analyzeTranscript.js'
import {
  aspectRatioOf,
  finite,
  isRecord,
  isReferenceId,
  items,
  mediaIsMissing,
  nativeClipsByTrack,
  safeText,
  sha256Digest,
} from './nativeProjectFields.js'

export const PLAN_STYLES = Object.freeze(['documentary', 'highlights', 'montage', 'narrative'])
export const IMPROVE_FOCUS_AREAS = Object.freeze(['gaps', 'pauses', 'fillers', 'audio', 'visual', 'pacing'])
const ASPECT_PRESETS = new Set(['16:9', '9:16', '1:1', '4:5', '21:9'])
const MAX_PLANNED_CLIPS = 60
const MAX_PLAN_BEATS = 1000
const MIN_CLIP_SEC = 0.4

function roundSec(value) {
  return Math.round(value * 1000) / 1000
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function makeUniqueIdFactory(project) {
  const used = new Set()
  const addId = (value) => {
    if (typeof value === 'string' && value) used.add(value)
  }
  for (const track of items(project?.timeline?.tracks)) {
    addId(track?.id)
    for (const clip of items(track?.clips)) addId(clip?.id)
  }
  for (const key of ['subtitleClips', 'titleClips', 'textClips', 'graphics', 'shapes', 'svgs']) {
    for (const item of items(project?.timeline?.[key])) addId(item?.id)
  }
  let counter = 1
  return (prefix) => {
    let candidate = `${prefix}_${counter}`
    while (used.has(candidate)) {
      counter += 1
      candidate = `${prefix}_${counter}`
    }
    used.add(candidate)
    counter += 1
    return candidate
  }
}

function itemDigest(item) {
  return sha256Digest(item?.omnimuxSource?.digest)
    ?? sha256Digest(item?.sourceRef?.digest)
    ?? sha256Digest(
      typeof item?.omnimuxSource?.version === 'string' && item.omnimuxSource.version.startsWith('sha256:')
        ? item.omnimuxSource.version.slice('sha256:'.length)
        : undefined,
    )
}

function isBgmLikeAudio(item, note) {
  const hay = [
    safeText(item?.name, 160),
    safeText(note?.summary, 500),
    ...items(note?.tags),
  ].filter(Boolean).join(' ').toLowerCase()
  return /\b(bgm|music|background|soundtrack|beat|instrumental|song|score)\b|配乐|背景音乐|音乐/.test(hay)
}

function mediaDurationSec(item, indexEntry) {
  const fromMeta = finite(item?.metadata?.duration)
  if (fromMeta && fromMeta > 0) return fromMeta
  const fromIndex = finite(indexEntry?.durationSec)
  if (fromIndex && fromIndex > 0) return fromIndex
  return item?.type === 'image' ? 3.5 : 0
}

function indexBrightness(indexEntry) {
  return finite(indexEntry?.videoQuality?.avgBrightness)
}

function indexLoudnessLufs(indexEntry) {
  if (indexEntry?.audio?.available !== true || indexEntry?.audio?.silent === true) return undefined
  return finite(indexEntry?.audio?.integratedLufs)
}

function indexQualityBonus(indexEntry, style) {
  const q = indexEntry?.videoQuality
  if (!q) return 0
  let bonus = 0
  const avgBrightness = finite(q.avgBrightness)
  if (avgBrightness !== undefined) {
    bonus += (avgBrightness >= 45 && avgBrightness <= 210) ? 0.8 : -0.6
  }
  if (q.blurMetricAvailable === true) {
    const avgBlur = finite(q.avgBlur)
    if (avgBlur !== undefined) {
      if (avgBlur < 5) bonus += 0.6
      else if (avgBlur >= 12) bonus -= 0.5
    }
  }
  if ((style === 'highlights' || style === 'montage') && q.motionLevel === 'high') {
    bonus += 0.7
  }
  return bonus
}

function collectCandidateSegments(item, { style, indexEntry, note }) {
  const baseDur = mediaDurationSec(item, indexEntry)
  const name = safeText(item?.name, 120) || item.id
  const summary = safeText(note?.summary, 160) || ''
  const tags = items(note?.tags)
  const indexTags = items(indexEntry?.visualTags)
  const combinedTags = [...new Set([...tags, ...indexTags])]

  if (item.type === 'image') {
    const dur = style === 'montage' ? 1.8 : style === 'highlights' ? 2.4 : 3.5
    return [{
      mediaId: item.id,
      mediaType: 'image',
      name,
      summary,
      tags: combinedTags,
      sourceInSec: 0,
      sourceOutSec: dur,
      durationSec: dur,
      score: (note ? 2.5 : 1) + (combinedTags.length ? 0.5 : 0),
      hasSpeech: false,
      indexEntry,
    }]
  }

  if (!(baseDur >= MIN_CLIP_SEC)) return []
  const candidates = []
  const qualityBonus = indexQualityBonus(indexEntry, style)
  const hasSpeech = item?.metadata?.hasAudio !== false
    && (style === 'documentary' || style === 'narrative' || /\b(talk|speech|voice|interview|dialogue)\b|口播|采访|人声|对话/i.test(`${name} ${summary} ${combinedTags.join(' ')}`))

  // 1. Agent-authored shot notes take highest semantic precedence.
  for (const shot of items(note?.shots)) {
    const start = finite(shot?.fromSec ?? shot?.startSec)
    const end = finite(shot?.toSec ?? shot?.endSec)
    if (start === undefined || end === undefined || end <= start) continue
    const clampedStart = clamp(start, 0, Math.max(0, baseDur - MIN_CLIP_SEC))
    const clampedEnd = Math.min(baseDur, Math.max(clampedStart, end))
    const span = clampedEnd - clampedStart
    if (span < MIN_CLIP_SEC) continue
    const maxShotDur = style === 'montage' ? 2.4 : style === 'highlights' ? 3.5 : 7.5
    const useEnd = Math.min(clampedEnd, clampedStart + maxShotDur)
    candidates.push({
      mediaId: item.id,
      mediaType: 'video',
      name,
      label: safeText(shot?.label || summary, 80) || name,
      summary,
      tags: combinedTags,
      sourceInSec: roundSec(clampedStart),
      sourceOutSec: roundSec(useEnd),
      durationSec: roundSec(useEnd - clampedStart),
      score: 4 + qualityBonus + (hasSpeech ? 0.8 : 0),
      hasSpeech,
      indexEntry,
    })
  }

  // 2. FFmpeg scene cuts split long footage into cohesive sub-shots.
  if (candidates.length === 0) {
    const cutTimes = items(indexEntry?.sceneCuts)
      .map((entry) => (typeof entry === 'number' ? entry : finite(entry?.timeSec)))
      .filter((t) => t !== undefined && t > 0.3 && t < baseDur - 0.3)
      .sort((a, b) => a - b)
    const boundaries = [0, ...cutTimes, baseDur]
    const targetSegMax = style === 'montage' ? 2.2 : style === 'highlights' ? 3.2 : 6.0
    const targetSegMin = style === 'montage' ? 0.8 : 1.5
    for (let i = 0; i < boundaries.length - 1; i++) {
      const segStart = boundaries[i]
      const segLimit = boundaries[i + 1]
      const rawLen = segLimit - segStart
      if (rawLen < Math.min(targetSegMin, baseDur)) continue
      const useDur = clamp(rawLen, MIN_CLIP_SEC, targetSegMax)
      const segEnd = roundSec(segStart + useDur)
      const actualDur = roundSec(segEnd - roundSec(segStart))
      if (actualDur < MIN_CLIP_SEC) continue
      candidates.push({
        mediaId: item.id,
        mediaType: 'video',
        name,
        label: summary || `${name} #${candidates.length + 1}`,
        summary,
        tags: combinedTags,
        sourceInSec: roundSec(segStart),
        sourceOutSec: segEnd,
        durationSec: actualDur,
        score: (note ? 2.8 : 1.8) + qualityBonus + (hasSpeech ? 0.8 : 0) - candidates.length * 0.05,
        hasSpeech,
        indexEntry,
      })
      if (candidates.length >= 6) break
    }
  }

  // 3. Fallback representative windows across unindexed source media.
  if (candidates.length === 0) {
    const windowDur = style === 'montage'
      ? Math.min(baseDur, 2.0)
      : style === 'highlights'
        ? Math.min(baseDur, 3.0)
        : Math.min(baseDur, 5.5)
    const segEnd = roundSec(windowDur)
    candidates.push({
      mediaId: item.id,
      mediaType: 'video',
      name,
      label: summary || name,
      summary,
      tags: combinedTags,
      sourceInSec: 0,
      sourceOutSec: segEnd,
      durationSec: segEnd,
      score: (note ? 2.4 : 1.0) + qualityBonus + (hasSpeech ? 0.8 : 0),
      hasSpeech,
      indexEntry,
    })
    if (baseDur >= windowDur * 2.2 && style !== 'documentary') {
      const secondIn = roundSec(baseDur * 0.55)
      const secondEnd = roundSec(Math.min(baseDur, secondIn + windowDur))
      if (secondEnd - secondIn >= MIN_CLIP_SEC) {
        candidates.push({
          mediaId: item.id,
          mediaType: 'video',
          name,
          label: `${name} mid`,
          summary,
          tags: combinedTags,
          sourceInSec: secondIn,
          sourceOutSec: secondEnd,
          durationSec: roundSec(secondEnd - secondIn),
          score: (note ? 2.1 : 0.85) + qualityBonus,
          hasSpeech,
          indexEntry,
        })
      }
    }
  }

  return candidates
}

/** Validate rough-cut planner parameters. */
export function validatePlanOptions(options = {}) {
  const style = options.style === undefined ? 'documentary' : String(options.style).trim()
  if (!PLAN_STYLES.includes(style)) {
    throw ClipDomainError.invalidJson(`style must be one of: ${PLAN_STYLES.join(', ')}.`)
  }
  let targetDurationSec
  if (options.targetDurationSec !== undefined) {
    if (typeof options.targetDurationSec !== 'number' || !Number.isFinite(options.targetDurationSec)
      || options.targetDurationSec < 1 || options.targetDurationSec > 3600) {
      throw ClipDomainError.invalidJson('targetDurationSec must be between 1 and 3600 seconds.')
    }
    targetDurationSec = roundSec(options.targetDurationSec)
  }
  let aspectRatio
  if (options.aspectRatio !== undefined) {
    aspectRatio = String(options.aspectRatio).trim()
    if (!ASPECT_PRESETS.has(aspectRatio)) {
      throw ClipDomainError.invalidJson('aspectRatio must be one of 16:9, 9:16, 1:1, 4:5, or 21:9.')
    }
  }
  let beats
  if (options.beats !== undefined) {
    if (!Array.isArray(options.beats) || options.beats.length < 2 || options.beats.length > MAX_PLAN_BEATS) {
      throw ClipDomainError.invalidJson(`beats must be an array of between 2 and ${MAX_PLAN_BEATS} seconds.`)
    }
    const clean = []
    for (let i = 0; i < options.beats.length; i++) {
      const value = options.beats[i]
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 86400) {
        throw ClipDomainError.invalidJson(`beats[${i}] must be a non-negative finite number of seconds.`)
      }
      clean.push(roundSec(value))
    }
    clean.sort((a, b) => a - b)
    beats = []
    for (const beat of clean) {
      if (beats.length === 0 || beat - beats[beats.length - 1] >= 0.05) {
        beats.push(beat)
      }
    }
    if (beats.length < 2) {
      throw ClipDomainError.invalidJson('beats must contain at least 2 distinct beat timestamps.')
    }
  }
  const maxClips = options.maxClips === undefined ? 24 : options.maxClips
  if (!Number.isInteger(maxClips) || maxClips < 1 || maxClips > MAX_PLANNED_CLIPS) {
    throw ClipDomainError.invalidJson(`maxClips must be an integer between 1 and ${MAX_PLANNED_CLIPS}.`)
  }
  const targetLufs = options.targetLufs === undefined ? -14 : options.targetLufs
  if (typeof targetLufs !== 'number' || !Number.isFinite(targetLufs) || targetLufs < -36 || targetLufs > -5) {
    throw ClipDomainError.invalidJson('targetLufs must be between -36 and -5.')
  }
  return { style, targetDurationSec, aspectRatio, beats, maxClips, targetLufs }
}

/** Validate timeline improvement analyzer options. */
export function validateImproveOptions(options = {}) {
  const targetLufs = options.targetLufs === undefined ? -14 : options.targetLufs
  if (typeof targetLufs !== 'number' || !Number.isFinite(targetLufs) || targetLufs < -36 || targetLufs > -5) {
    throw ClipDomainError.invalidJson('targetLufs must be between -36 and -5.')
  }
  const maxStaticShotSec = options.maxStaticShotSec === undefined ? 8 : options.maxStaticShotSec
  if (typeof maxStaticShotSec !== 'number' || !Number.isFinite(maxStaticShotSec) || maxStaticShotSec < 2 || maxStaticShotSec > 60) {
    throw ClipDomainError.invalidJson('maxStaticShotSec must be between 2 and 60 seconds.')
  }
  const minPauseSec = options.minPauseSec === undefined ? 0.7 : options.minPauseSec
  if (typeof minPauseSec !== 'number' || !Number.isFinite(minPauseSec) || minPauseSec < 0.05 || minPauseSec > 60) {
    throw ClipDomainError.invalidJson('minPauseSec must be between 0.05 and 60 seconds.')
  }
  const keepPauseSec = options.keepPauseSec === undefined ? Math.min(0.2, minPauseSec) : options.keepPauseSec
  if (typeof keepPauseSec !== 'number' || !Number.isFinite(keepPauseSec) || keepPauseSec < 0 || keepPauseSec > minPauseSec) {
    throw ClipDomainError.invalidJson('keepPauseSec must be between 0 and minPauseSec.')
  }
  let focusSet = new Set(IMPROVE_FOCUS_AREAS)
  if (options.focus !== undefined) {
    if (!Array.isArray(options.focus) || options.focus.length === 0 || options.focus.length > IMPROVE_FOCUS_AREAS.length) {
      throw ClipDomainError.invalidJson(`focus must be a non-empty list drawn from: ${IMPROVE_FOCUS_AREAS.join(', ')}.`)
    }
    const clean = []
    for (let i = 0; i < options.focus.length; i++) {
      const area = String(options.focus[i]).trim()
      if (!IMPROVE_FOCUS_AREAS.includes(area)) {
        throw ClipDomainError.invalidJson(`focus[${i}] must be one of: ${IMPROVE_FOCUS_AREAS.join(', ')}.`)
      }
      clean.push(area)
    }
    focusSet = new Set(clean)
  }
  return { targetLufs, maxStaticShotSec, minPauseSec, keepPauseSec, focus: [...focusSet], focusSet }
}

/**
 * Deterministic zero-LLM rough-cut assembly planner that synthesizes ready-to-apply
 * `clip_edit` operations from project media metadata, cached FFmpeg indexes, and visual notes.
 */
export async function buildRoughCutPlan({
  project,
  style: rawStyle,
  targetDurationSec: rawTargetDurationSec,
  aspectRatio: rawAspectRatio,
  beats: rawBeats,
  maxClips: rawMaxClips,
  targetLufs: rawTargetLufs,
  notesStore,
  indexStore,
}) {
  const { style, targetDurationSec, aspectRatio, beats, maxClips, targetLufs } = validatePlanOptions({
    style: rawStyle,
    targetDurationSec: rawTargetDurationSec,
    aspectRatio: rawAspectRatio,
    beats: rawBeats,
    maxClips: rawMaxClips,
    targetLufs: rawTargetLufs,
  })

  const mediaItems = items(project?.mediaLibrary?.items).filter((item) => item && isReferenceId(item.id) && !mediaIsMissing(item))
  const visualItems = mediaItems.filter((item) => item.type === 'video' || item.type === 'image')
  if (visualItems.length === 0) {
    throw ClipDomainError.mediaMissing('Project has no available video or image media items to build a rough-cut plan.')
  }
  const audioItems = mediaItems.filter((item) => item.type === 'audio')

  const nextId = makeUniqueIdFactory(project)
  const noteByMediaId = new Map()
  const indexByMediaId = new Map()
  let indexedMediaCount = 0
  let notedMediaCount = 0

  for (const item of mediaItems) {
    const digest = itemDigest(item)
    if (!digest) continue
    const [note, indexEntry] = await Promise.all([
      notesStore ? notesStore.get(digest) : Promise.resolve(null),
      indexStore ? indexStore.get(digest) : Promise.resolve(null),
    ])
    if (note) {
      noteByMediaId.set(item.id, note)
      notedMediaCount += 1
    }
    if (indexEntry) {
      indexByMediaId.set(item.id, indexEntry)
      indexedMediaCount += 1
    }
  }

  const allCandidates = []
  for (const item of visualItems) {
    const segs = collectCandidateSegments(item, {
      style,
      note: noteByMediaId.get(item.id) ?? null,
      indexEntry: indexByMediaId.get(item.id) ?? null,
    })
    allCandidates.push(...segs)
  }
  if (allCandidates.length === 0) {
    throw ClipDomainError.invalidJson('Available visual media lacks usable duration metadata to assemble clips.')
  }

  // Order candidates deterministically based on style.
  const orderedCandidates = [...allCandidates].sort((a, b) => {
    if (style === 'documentary' || style === 'narrative') {
      if (a.hasSpeech !== b.hasSpeech) return a.hasSpeech ? -1 : 1
    }
    if (b.score !== a.score) return b.score - a.score
    if (a.mediaId !== b.mediaId) return a.mediaId.localeCompare(b.mediaId)
    return a.sourceInSec - b.sourceInSec
  })

  // Interleave across distinct media IDs for montage/highlights so edits feel dynamic.
  const arranged = []
  if (style === 'montage' || style === 'highlights') {
    const byMedia = new Map()
    for (const seg of orderedCandidates) {
      if (!byMedia.has(seg.mediaId)) byMedia.set(seg.mediaId, [])
      byMedia.get(seg.mediaId).push(seg)
    }
    const buckets = [...byMedia.values()]
    let more = true
    while (more) {
      more = false
      for (const bucket of buckets) {
        if (bucket.length > 0) {
          arranged.push(bucket.shift())
          more = true
        }
      }
    }
  } else {
    arranged.push(...orderedCandidates)
  }

  const tracks = items(project?.timeline?.tracks)
  const hasVideoCandidate = arranged.some((seg) => seg.mediaType !== 'image')
  const existingVideoTrack = tracks.find((track) => (
    !track.locked && (track.type === 'video' || (!hasVideoCandidate && track.type === 'image'))
  ))
  const videoTrackId = existingVideoTrack?.id ?? nextId('auto_video')
  const videoTrackAdded = !existingVideoTrack

  const byTrack = nativeClipsByTrack(project)
  const existingVideoEnd = existingVideoTrack
    ? items(byTrack.get(existingVideoTrack.id)).reduce((maxEnd, entry) => {
        const start = finite(entry?.clip?.startTime, 0)
        const dur = finite(entry?.clip?.duration, 0)
        return Math.max(maxEnd, start + dur)
      }, 0)
    : 0

  const operations = []
  const currentAspect = aspectRatioOf(project?.settings ?? {})
  if (aspectRatio && aspectRatio !== currentAspect) {
    operations.push({ type: 'set_sequence', aspectPreset: aspectRatio })
  }

  // Reserve budget slots for trailing audio bed & dialogue type tags so total ops never exceed 100.
  const sortedAudio = [...audioItems].sort((a, b) => {
    const bgmA = isBgmLikeAudio(a, noteByMediaId.get(a.id))
    const bgmB = isBgmLikeAudio(b, noteByMediaId.get(b.id))
    if (bgmA !== bgmB) return bgmA ? -1 : 1
    return mediaDurationSec(b, indexByMediaId.get(b.id)) - mediaDurationSec(a, indexByMediaId.get(a.id))
  })
  const primaryAudio = sortedAudio[0]
  const primaryAudioDur = primaryAudio ? mediaDurationSec(primaryAudio, indexByMediaId.get(primaryAudio.id)) : 0
  const existingAudioTrack = tracks.find((track) => !track.locked && !track.muted && track.type === 'audio')
  const audioTrackWillBeAdded = !existingAudioTrack
  const audioBedAvailable = Boolean(primaryAudio && primaryAudioDur >= MIN_CLIP_SEC)
  const baseAudioReserve = audioBedAvailable ? (audioTrackWillBeAdded ? 4 : 3) : 0

  const beatIntervals = []
  if (style === 'montage' && beats && beats.length >= 2) {
    for (let i = 0; i < beats.length - 1; i++) {
      const span = beats[i + 1] - beats[i]
      if (span >= 0.4 && span <= 8) beatIntervals.push(roundSec(span))
    }
  }

  let cursorSec = roundSec(existingVideoEnd)
  const sequenceStartSec = cursorSec
  let remainingBudget = targetDurationSec
  const placedVisualClips = []
  const chapters = []
  let reservedSpeechTagOps = 0

  for (let i = 0; i < arranged.length && placedVisualClips.length < maxClips; i++) {
    if (remainingBudget !== undefined && remainingBudget < MIN_CLIP_SEC) break
    const seg = arranged[i]
    let desiredDur = seg.durationSec
    if (beatIntervals.length > 0) {
      const beatDur = beatIntervals[placedVisualClips.length % beatIntervals.length]
      desiredDur = Math.min(desiredDur, Math.max(MIN_CLIP_SEC, beatDur))
    }
    if (remainingBudget !== undefined && desiredDur > remainingBudget) {
      desiredDur = roundSec(remainingBudget)
    }
    if (desiredDur < MIN_CLIP_SEC) continue

    const trackAddSlot = videoTrackAdded && placedVisualClips.length === 0 ? 1 : 0
    const nextSpeechTagSlot = audioBedAvailable && seg.hasSpeech ? 1 : 0
    if (operations.length + trackAddSlot + 1 + baseAudioReserve + reservedSpeechTagOps + nextSpeechTagSlot > 100) {
      break
    }

    if (trackAddSlot > 0) {
      operations.push({ type: 'add_track', trackType: 'video', trackId: videoTrackId, name: 'Main Video' })
    }

    const clipId = nextId('auto_clip')
    if (seg.mediaType === 'image') {
      operations.push({
        type: 'add_clip',
        trackId: videoTrackId,
        mediaId: seg.mediaId,
        clipId,
        startSec: cursorSec,
        durationSec: desiredDur,
      })
    } else {
      const srcOut = roundSec(seg.sourceInSec + desiredDur)
      const actualDur = roundSec(srcOut - seg.sourceInSec)
      if (actualDur < MIN_CLIP_SEC) continue
      operations.push({
        type: 'add_clip',
        trackId: videoTrackId,
        mediaId: seg.mediaId,
        clipId,
        startSec: cursorSec,
        sourceInSec: seg.sourceInSec,
        sourceOutSec: srcOut,
      })
      desiredDur = actualDur
    }

    placedVisualClips.push({
      clipId,
      mediaId: seg.mediaId,
      name: seg.name,
      label: seg.label ?? seg.name,
      startSec: cursorSec,
      durationSec: desiredDur,
      hasSpeech: seg.hasSpeech,
      indexEntry: seg.indexEntry,
    })
    if (nextSpeechTagSlot > 0) reservedSpeechTagOps += 1

    const tailReserve = baseAudioReserve + reservedSpeechTagOps
    // Add gentle post-placement polish only while keeping room for remaining tail ops.
    const avgBrightness = indexBrightness(seg.indexEntry)
    if (avgBrightness !== undefined && operations.length + tailReserve + 1 <= 100) {
      if (avgBrightness < 45) {
        operations.push({ type: 'set_grade', clipId, exposure: roundSec(clamp((55 - avgBrightness) / 140, 0.08, 0.35)) })
      } else if (avgBrightness > 210) {
        operations.push({ type: 'set_grade', clipId, exposure: roundSec(-clamp((avgBrightness - 210) / 140, 0.08, 0.3)) })
      }
    }

    const measuredLufs = indexLoudnessLufs(seg.indexEntry)
    if (seg.hasSpeech && measuredLufs !== undefined && Math.abs(targetLufs - measuredLufs) >= 2
      && operations.length + tailReserve + 1 <= 100) {
      const gainRatio = clamp(Math.pow(10, (targetLufs - measuredLufs) / 20), 0.3, 2)
      operations.push({ type: 'set_volume', clipId, volume: roundSec(gainRatio) })
    }

    if (style === 'documentary' || style === 'narrative' || placedVisualClips.length === 1 || placedVisualClips.length % 3 === 1) {
      const chapterLabel = safeText(seg.label || seg.name, 48) || `Part ${chapters.length + 1}`
      chapters.push({ timeSec: cursorSec, label: chapterLabel })
      if (operations.length + tailReserve + 1 <= 100) {
        operations.push({ type: 'set_marker', timeSec: cursorSec, label: chapterLabel, kind: 'chapter' })
      }
    }

    cursorSec = roundSec(cursorSec + desiredDur)
    if (remainingBudget !== undefined) {
      remainingBudget = roundSec(remainingBudget - desiredDur)
    }
  }

  if (placedVisualClips.length === 0) {
    throw ClipDomainError.invalidJson('Available visual media segments did not yield any valid clip placements.')
  }

  const totalPlannedDurationSec = roundSec(cursorSec - sequenceStartSec)
  let audioTrackAdded = false
  let placedAudioClipId

  if (audioBedAvailable && totalPlannedDurationSec >= MIN_CLIP_SEC && operations.length + baseAudioReserve <= 100) {
    const audioTrackId = existingAudioTrack?.id ?? nextId('auto_audio')
    audioTrackAdded = !existingAudioTrack
    const existingAudioEnd = existingAudioTrack
      ? items(byTrack.get(existingAudioTrack.id)).reduce((maxEnd, entry) => {
          const start = finite(entry?.clip?.startTime, 0)
          const dur = finite(entry?.clip?.duration, 0)
          return Math.max(maxEnd, start + dur)
        }, 0)
      : 0
    const audioStart = roundSec(Math.max(sequenceStartSec, existingAudioEnd))
    const desiredAudioDur = roundSec(Math.min(primaryAudioDur, totalPlannedDurationSec))
    if (desiredAudioDur >= MIN_CLIP_SEC) {
      if (audioTrackAdded) {
        operations.push({ type: 'add_track', trackType: 'audio', trackId: audioTrackId, name: 'Audio Bed' })
      }
      placedAudioClipId = nextId('auto_bgm')
      operations.push({
        type: 'add_clip',
        trackId: audioTrackId,
        mediaId: primaryAudio.id,
        clipId: placedAudioClipId,
        startSec: audioStart,
        sourceInSec: 0,
        sourceOutSec: desiredAudioDur,
      })
      const hasSpeechVisual = placedVisualClips.some((c) => c.hasSpeech)
      const baseVol = hasSpeechVisual ? 0.35 : 0.85
      operations.push({
        type: 'set_volume',
        clipId: placedAudioClipId,
        volume: baseVol,
        fadeInSec: Math.min(0.4, roundSec(desiredAudioDur * 0.15)),
        fadeOutSec: Math.min(0.6, roundSec(desiredAudioDur * 0.2)),
      })
      if (hasSpeechVisual && operations.length < 100) {
        operations.push({
          type: 'set_audio_ducking',
          clipId: placedAudioClipId,
          audioType: 'music',
          enabled: true,
          amountDb: 12,
        })
        // Tag every dialogue clip with audioType only (never enabled: true, avoiding dialogue self-ducking).
        for (const speechClip of placedVisualClips) {
          if (speechClip.hasSpeech && operations.length < 100) {
            operations.push({
              type: 'set_audio_ducking',
              clipId: speechClip.clipId,
              audioType: 'dialogue',
            })
          }
        }
      }
    }
  }

  return {
    mode: 'plan',
    projectId: project.id,
    style,
    targetDurationSec: totalPlannedDurationSec,
    ...(targetDurationSec !== undefined ? { requestedTargetDurationSec: targetDurationSec } : {}),
    ...(aspectRatio ? { aspectRatio } : {}),
    mediaConsidered: {
      totalAvailable: mediaItems.length,
      visualCount: visualItems.length,
      audioCount: audioItems.length,
      indexedCount: indexedMediaCount,
      notedCount: notedMediaCount,
    },
    summary: {
      clipCount: placedVisualClips.length + (placedAudioClipId ? 1 : 0),
      visualClipCount: placedVisualClips.length,
      audioClipCount: placedAudioClipId ? 1 : 0,
      markerCount: chapters.length,
      videoTrackAdded,
      audioTrackAdded,
      usedBeatSync: beatIntervals.length > 0,
      operationCount: operations.length,
    },
    chapters,
    operations,
    rationale: [
      `Selected ${placedVisualClips.length} segment(s) across ${new Set(placedVisualClips.map((c) => c.mediaId)).size} visual asset(s) using ${style} pacing.`,
      indexedMediaCount > 0 || notedMediaCount > 0
        ? `Ranked segments using ${indexedMediaCount} cached FFmpeg index(es) and ${notedMediaCount} visual note(s).`
        : 'Used media metadata durations (run media_index or note_media for finer shot segmentation).',
      ...(placedAudioClipId ? ['Added audio bed with entrance/exit fades and automatic speech ducking when dialogue is present.'] : []),
    ],
  }
}

/**
 * Inspect an existing saved project timeline across diagnostics, transcript pauses/fillers,
 * audio ducking/loudness, exposure, and static shot pacing to produce an ordered
 * non-destructive fix plan ready for `clip_edit`.
 */
export async function buildTimelineImprovements({
  project,
  revision = 0,
  targetLufs: rawTargetLufs,
  maxStaticShotSec: rawMaxStaticShotSec,
  minPauseSec: rawMinPauseSec,
  keepPauseSec: rawKeepPauseSec,
  focus: rawFocus,
  notesStore,
  indexStore,
}) {
  const { targetLufs, maxStaticShotSec, minPauseSec, keepPauseSec, focus, focusSet } = validateImproveOptions({
    targetLufs: rawTargetLufs,
    maxStaticShotSec: rawMaxStaticShotSec,
    minPauseSec: rawMinPauseSec,
    keepPauseSec: rawKeepPauseSec,
    focus: rawFocus,
  })

  const diagnostics = diagnoseNativeProject({ projectId: project.id, project, revision })
  const transcript = analyzeProjectTranscript(project, { minPauseSec, keepPauseSec })
  const tracks = items(project?.timeline?.tracks)
  const byTrack = nativeClipsByTrack(project)
  const mediaById = new Map(items(project?.mediaLibrary?.items).map((item) => [item.id, item]))

  const noteByMediaId = new Map()
  const indexByMediaId = new Map()
  for (const item of mediaById.values()) {
    const digest = itemDigest(item)
    if (!digest) continue
    const [note, indexEntry] = await Promise.all([
      notesStore ? notesStore.get(digest) : Promise.resolve(null),
      indexStore ? indexStore.get(digest) : Promise.resolve(null),
    ])
    if (note) noteByMediaId.set(item.id, note)
    if (indexEntry) indexByMediaId.set(item.id, indexEntry)
  }

  const findings = []
  const rippleGapOps = []
  const transcriptOps = []

  // Collect all placed media clips with track metadata.
  const placedClips = []
  for (const track of tracks) {
    for (const entry of items(byTrack.get(track.id))) {
      if (entry.kind !== 'media') continue
      const mediaItem = mediaById.get(entry.clip.mediaId)
      placedClips.push({ track, clip: entry.clip, mediaItem })
    }
  }

  const hasLockedOverlapAfter = (startSec) => tracks.some((track) => (
    track.locked === true && items(byTrack.get(track.id)).some((entry) => {
      const s = finite(entry?.clip?.startTime, 0)
      const d = finite(entry?.clip?.duration, 0)
      return s + d > startSec + 1e-6
    })
  ))

  const pushPropertyOp = (category, priority, findingIdx, op) => {
    propertyEntries.push({ category, priority, findingIdx, op })
  }
  const propertyEntries = []

  // 1. Gaps (from diagnostics timeline_gap)
  if (focusSet.has('gaps')) {
    const rawGaps = items(diagnostics.issues)
      .filter((issue) => issue.code === 'timeline_gap' && finite(issue.toSec, 0) - finite(issue.fromSec, 0) >= 0.08)
      .map((issue) => ({ fromSec: roundSec(issue.fromSec), toSec: roundSec(issue.toSec) }))
      .sort((a, b) => b.fromSec - a.fromSec)

    for (const gap of rawGaps) {
      if (gap.toSec <= gap.fromSec) continue
      const blockedByLock = hasLockedOverlapAfter(gap.fromSec)
      findings.push({
        category: 'gaps',
        severity: 'high',
        fromSec: gap.fromSec,
        toSec: gap.toSec,
        message: blockedByLock
          ? `Black gap (${gap.fromSec}s - ${gap.toSec}s) overlaps a locked track; unlock the track before rippling.`
          : `Black gap of ${roundSec(gap.toSec - gap.fromSec)}s (${gap.fromSec}s - ${gap.toSec}s).`,
        actionable: !blockedByLock,
        ...(blockedByLock ? { blockedReason: 'track-locked' } : {}),
      })
      if (!blockedByLock) {
        rippleGapOps.push({
          type: 'remove_range',
          fromSec: gap.fromSec,
          toSec: gap.toSec,
          ripple: true,
        })
      }
    }
  }

  // 2. Pauses & fillers (from transcript)
  if (focusSet.has('pauses') && items(transcript.pauses).length > 0) {
    const earliestPauseCut = Math.min(...transcript.pauses.map((p) => finite(p.cutFromSec, Number.POSITIVE_INFINITY)))
    const blockedByLock = Number.isFinite(earliestPauseCut) && hasLockedOverlapAfter(earliestPauseCut)
    findings.push({
      category: 'pauses',
      severity: 'medium',
      count: transcript.pauses.length,
      message: blockedByLock
        ? `${transcript.pauses.length} pause(s) detected, but a locked track overlaps the cut range.`
        : `${transcript.pauses.length} pause(s) longer than ${minPauseSec}s can be ripple-tightened to ${keepPauseSec}s.`,
      actionable: !blockedByLock,
      ...(blockedByLock ? { blockedReason: 'track-locked' } : {}),
    })
    if (!blockedByLock) {
      transcriptOps.push({
        type: 'cut_transcript_ranges',
        mode: 'pauses',
        minPauseSec,
        keepPauseSec,
      })
    }
  }
  if (focusSet.has('fillers') && items(transcript.fillers).length > 0) {
    const earliestFiller = Math.min(...transcript.fillers.map((f) => finite(f.startSec, Number.POSITIVE_INFINITY)))
    const blockedByLock = Number.isFinite(earliestFiller) && hasLockedOverlapAfter(earliestFiller)
    findings.push({
      category: 'fillers',
      severity: 'medium',
      count: transcript.fillers.length,
      message: blockedByLock
        ? `${transcript.fillers.length} spoken filler phrase(s) detected, but a locked track overlaps the cut range.`
        : `${transcript.fillers.length} spoken filler phrase(s) detected in transcript.`,
      actionable: !blockedByLock,
      ...(blockedByLock ? { blockedReason: 'track-locked' } : {}),
    })
    if (!blockedByLock) {
      transcriptOps.push({
        type: 'cut_transcript_ranges',
        mode: 'fillers',
      })
    }
  }

  // 3. Audio balance, fades & ducking
  if (focusSet.has('audio')) {
    const dialogueCandidates = placedClips.filter(({ track, clip, mediaItem }) => (
      !track.muted
      && clip.muted !== true
      && (mediaItem?.type === 'video' || mediaItem?.type === 'audio')
      && (mediaItem.type === 'video' || !isBgmLikeAudio(mediaItem, noteByMediaId.get(mediaItem?.id)))
      && mediaItem?.metadata?.hasAudio !== false
    ))
    const musicCandidates = placedClips.filter(({ track, clip, mediaItem }) => (
      !track.muted
      && clip.muted !== true
      && track.type === 'audio'
      && mediaItem?.type === 'audio'
      && (isBgmLikeAudio(mediaItem, noteByMediaId.get(mediaItem?.id)) || dialogueCandidates.some((d) => d.mediaItem?.type === 'video'))
    ))

    if (dialogueCandidates.length > 0 && musicCandidates.length > 0) {
      for (const { track, clip } of musicCandidates) {
        if (!clip.metadata?.liveDucking?.enabled) {
          const locked = track.locked === true
          const idx = findings.push({
            category: 'audio',
            severity: 'medium',
            clipId: clip.id,
            message: locked
              ? `Music clip "${safeText(clip.name, 80) || clip.id}" lacks ducking, but its track is locked.`
              : `Music clip "${safeText(clip.name, 80) || clip.id}" has no dialogue auto-ducking.`,
            actionable: !locked,
            ...(locked ? { blockedReason: 'track-locked' } : {}),
          }) - 1
          if (!locked) {
            pushPropertyOp('audio', 2, idx, {
              type: 'set_audio_ducking',
              clipId: clip.id,
              audioType: 'music',
              enabled: true,
              amountDb: 12,
            })
          }
        }
      }
      for (const { track, clip } of dialogueCandidates) {
        if (!track.locked && clip.audioType !== 'dialogue') {
          // Only tag dialogue role; omit `enabled` so dialogue clips never self-duck against each other.
          pushPropertyOp('audio', 2, -1, {
            type: 'set_audio_ducking',
            clipId: clip.id,
            audioType: 'dialogue',
          })
        }
      }
    }

    for (const { track, clip } of placedClips) {
      if (track.locked || clip.muted === true) continue
      const fadeIn = finite(clip.fade?.fadeIn, 0)
      const fadeOut = finite(clip.fade?.fadeOut, 0)
      const indexEntry = indexByMediaId.get(clip.mediaId)
      const measuredLufs = indexLoudnessLufs(indexEntry)
      const curVolume = finite(clip.volume, 1)
      let desiredVolume
      let findingIdx = -1
      if (measuredLufs !== undefined && Math.abs(targetLufs - measuredLufs) >= 2 && Math.abs(curVolume - 1) < 0.05) {
        desiredVolume = roundSec(clamp(Math.pow(10, (targetLufs - measuredLufs) / 20), 0.25, 2))
        findingIdx = findings.push({
          category: 'audio',
          severity: 'low',
          clipId: clip.id,
          measuredLufs,
          targetLufs,
          message: `Clip "${safeText(clip.name, 80) || clip.id}" measures ${measuredLufs} LUFS (target ${targetLufs} LUFS).`,
          actionable: true,
        }) - 1
      }
      const needsAudioFade = track.type === 'audio' && clip.duration >= 2 && (fadeIn === 0 || fadeOut === 0)
      if (needsAudioFade) {
        findingIdx = findings.push({
          category: 'audio',
          severity: 'low',
          clipId: clip.id,
          message: `Audio clip "${safeText(clip.name, 80) || clip.id}" lacks entrance/exit fades.`,
          actionable: true,
        }) - 1
      }
      if (desiredVolume !== undefined || needsAudioFade) {
        pushPropertyOp('audio', 2, findingIdx, {
          type: 'set_volume',
          clipId: clip.id,
          ...(desiredVolume !== undefined ? { volume: desiredVolume } : {}),
          ...(needsAudioFade ? {
            fadeInSec: fadeIn > 0 ? fadeIn : 0.25,
            fadeOutSec: fadeOut > 0 ? fadeOut : 0.4,
          } : {}),
        })
      }
    }
  }

  // 4. Visual exposure from cached videoQuality.avgBrightness
  if (focusSet.has('visual')) {
    for (const { track, clip, mediaItem } of placedClips) {
      if (track.locked || (track.type !== 'video' && track.type !== 'image')) continue
      if (clip.colorGrading || items(clip.effects).length > 0) continue
      const indexEntry = indexByMediaId.get(clip.mediaId)
      const avgBrightness = indexBrightness(indexEntry)
      if (avgBrightness === undefined) continue
      if (avgBrightness < 45) {
        const exp = roundSec(clamp((55 - avgBrightness) / 140, 0.08, 0.35))
        const idx = findings.push({
          category: 'visual',
          severity: 'medium',
          clipId: clip.id,
          avgBrightness,
          message: `Clip "${safeText(clip.name || mediaItem?.name, 80) || clip.id}" is underexposed (avgBrightness ${avgBrightness}).`,
          actionable: true,
        }) - 1
        pushPropertyOp('visual', 1, idx, { type: 'set_grade', clipId: clip.id, exposure: exp })
      } else if (avgBrightness > 210) {
        const exp = roundSec(-clamp((avgBrightness - 210) / 140, 0.08, 0.3))
        const idx = findings.push({
          category: 'visual',
          severity: 'medium',
          clipId: clip.id,
          avgBrightness,
          message: `Clip "${safeText(clip.name || mediaItem?.name, 80) || clip.id}" is overexposed (avgBrightness ${avgBrightness}).`,
          actionable: true,
        }) - 1
        pushPropertyOp('visual', 1, idx, { type: 'set_grade', clipId: clip.id, exposure: exp })
      }
    }
  }

  // 5. Static shot pacing push-in animation
  if (focusSet.has('pacing')) {
    for (const { track, clip, mediaItem } of placedClips) {
      if (track.locked || (track.type !== 'video' && track.type !== 'image')) continue
      if (mediaItem?.type === 'audio' || mediaItem?.metadata?.hasVideo === false) continue
      if (clip.duration < maxStaticShotSec) continue
      const hasTransformKeyframes = items(clip.keyframes).some((kf) => String(kf?.property || '').startsWith('scale') || String(kf?.property || '').startsWith('position'))
      if (hasTransformKeyframes) continue
      const zoomEndSec = roundSec(Math.min(clip.duration, maxStaticShotSec))
      const idx = findings.push({
        category: 'pacing',
        severity: 'low',
        clipId: clip.id,
        durationSec: roundSec(clip.duration),
        message: `Static shot "${safeText(clip.name, 80) || clip.id}" runs ${roundSec(clip.duration)}s (>= ${maxStaticShotSec}s) without motion.`,
        actionable: true,
      }) - 1
      pushPropertyOp('pacing', 0, idx, {
        type: 'set_transform',
        clipId: clip.id,
        keyframeMode: 'merge',
        keyframes: [
          { timeSec: 0, scale: 1, easing: 'ease-out' },
          { timeSec: zoomEndSec, scale: 1.08, easing: 'ease-out' },
        ],
      })
    }
  }

  // CRITICAL ORDER & 100-OP CEILING:
  // Reserve structural ripple/transcript cuts first so high-priority continuity fixes
  // are never silently truncated when many property ops exist, dropping lowest-priority
  // property tweaks first (and marking deferred findings clearly).
  const structuralOps = [...rippleGapOps, ...transcriptOps].slice(0, 100)
  const propBudget = Math.max(0, 100 - structuralOps.length)
  let retainedProps = propertyEntries
  if (propertyEntries.length > propBudget) {
    const ranked = propertyEntries
      .map((entry, order) => ({ ...entry, order }))
      .sort((a, b) => (b.priority - a.priority) || (a.order - b.order))
    const kept = ranked.slice(0, propBudget).sort((a, b) => a.order - b.order)
    const dropped = ranked.slice(propBudget)
    for (const entry of dropped) {
      if (entry.findingIdx >= 0 && findings[entry.findingIdx]) {
        findings[entry.findingIdx] = { ...findings[entry.findingIdx], actionable: false, deferred: true }
      }
    }
    retainedProps = kept
  }
  const propertyOps = retainedProps.map((entry) => entry.op)
  const operations = [...propertyOps, ...structuralOps]

  const categoryCounts = {}
  for (const finding of findings) {
    categoryCounts[finding.category] = (categoryCounts[finding.category] ?? 0) + 1
  }

  return {
    mode: 'improve',
    projectId: project.id,
    revision,
    focus,
    findingCount: findings.length,
    categoryCounts,
    findings,
    operations,
    operationCount: operations.length,
  }
}
