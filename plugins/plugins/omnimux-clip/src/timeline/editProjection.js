import { MEDIA_HANDLE_SCOPES, isRecord, isReferenceId, safeText, sourceProjection } from './nativeProjectFields.js'

const EDIT_RESULT_FIELDS = 'type trackId index zIndex coordinateSpace clipId mediaId rightClipId transitionId instanceId templateId applicationId markerId startSec durationSec sourceInSec sourceOutSec atSec fromSec toSec timeSec label color kind created updated reused relinked versionUpdated ungrouped keyframeCount rampCleared pitchCorrection fitMode hasCrop animated reset preset clampedClipCount speed volume muted mode count closed minSilenceSec subtitleCount animationStyle cutDurationSec syncMode bpm beatCount audioType captionTrackId lookId hasColorGrading freezeFrameId freezeFrameCount cleared reversed audioClipId audioTrackId sourceClipId opacity width height fps backgroundFillMode backgroundColor solo gainDb fadeInSec fadeOutSec voiceIsolation'

export function readFields(row, keys) {
  const selected = {}
  for (const key of keys.split(' ')) {
    const value = row?.[key]
    if (key === 'id' || key.endsWith('Id')) {
      if (isReferenceId(value)) selected[key] = value
    } else if (typeof value === 'string') {
      selected[key] = safeText(value, key === 'text' ? 4000 : key === 'comment' ? 1000 : 160)
    } else if (typeof value === 'boolean' || Number.isFinite(value)) {
      selected[key] = value
    }
  }
  return selected
}

export function projectEditResult(row) {
  const result = readFields(row, EDIT_RESULT_FIELDS)
  for (const key of ['createdClipIds', 'removedClipIds', 'updatedClipIds', 'memberClipIds', 'addedOverlayClipIds']) {
    if (Array.isArray(row[key])) result[key] = row[key].filter(isReferenceId)
  }
  if (MEDIA_HANDLE_SCOPES.includes(row.scope)) result.scope = row.scope
  const source = sourceProjection(row.omnimuxSource)
  if (source) result.omnimuxSource = source
  if (row.inOut === null) result.inOut = null
  else if (isRecord(row.inOut)) result.inOut = readFields(row.inOut, 'inSec outSec')
  if (isRecord(row.transition)) result.transition = readFields(row.transition, 'type durationSec')
  if (isRecord(row.liveDucking) && typeof row.liveDucking.enabled === 'boolean') {
    result.liveDucking = readFields(row.liveDucking, 'enabled amountDb attackMs releaseMs holdMs')
  }
  if (Array.isArray(row.syncedClips)) {
    result.syncedClips = row.syncedClips
      .filter(isRecord)
      .map((entry) => readFields(entry, 'clipId startSec durationSec'))
  }
  if (Array.isArray(row.adjustedClips)) {
    result.adjustedClips = row.adjustedClips
      .filter(isRecord)
      .map((entry) => readFields(entry, 'clipId trackId previousOutSec outSec previousDurationSec durationSec'))
  }
  if (isRecord(row.overwritten)) {
    result.overwritten = {
      removedClipIds: Array.isArray(row.overwritten.removedClipIds) ? row.overwritten.removedClipIds.filter(isReferenceId) : [],
      trimmedClipIds: Array.isArray(row.overwritten.trimmedClipIds) ? row.overwritten.trimmedClipIds.filter(isReferenceId) : [],
      splitClipIds: Array.isArray(row.overwritten.splitClipIds) ? row.overwritten.splitClipIds.filter(isReferenceId) : [],
    }
  }
  if (Array.isArray(row.removed)) {
    result.removed = row.removed.filter(isRecord).map((range) => ({
      ...readFields(range, 'fromSec toSec'),
      createdClipIds: Array.isArray(range.createdClipIds) ? range.createdClipIds.filter(isReferenceId) : [],
      removedClipIds: Array.isArray(range.removedClipIds) ? range.removedClipIds.filter(isReferenceId) : [],
    }))
  }
  return result
}
