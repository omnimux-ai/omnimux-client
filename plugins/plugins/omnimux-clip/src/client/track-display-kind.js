/**
 * Pure, dependency-free classification helpers for timeline track header icons and labels.
 */

const AUDIO_ROLES = new Set(['dialogue', 'music', 'effects', 'ambience'])
const EXPLICIT_NON_VIDEO_TYPES = new Set(['audio', 'text', 'image', 'graphics'])
const GRAPHIC_ITEM_KINDS = new Set(['shape', 'svg', 'sticker', 'motion', 'adjustment'])
const DEFAULT_TRACK_NAME_PATTERN =
  /^(?:Video|Audio|Text|Image|Graphics|Track|Captions?|Dialogue|Music|Effects?|FX|Ambience|Titles?|视频|音频|文字|文本|字幕|图片|图形|轨道|对白|音乐|音效|环境音|标题)(?:\s*\d+)?$/i

export function classifyTrackDisplayKind({ type, role, items = [], hasVisual = false, hasAudio = false }) {
  if (role === 'captions') return 'text'
  if (AUDIO_ROLES.has(role)) return 'audio'
  if (EXPLICIT_NON_VIDEO_TYPES.has(type)) return type

  if (items.length > 0) {
    if (items.every((item) => item.kind === 'text')) return 'text'
    if (!hasVisual && hasAudio) return 'audio'
    if (items.every((item) => item.kind === 'media' && item.mediaItem?.type === 'image')) {
      return 'image'
    }
    if (items.every((item) => GRAPHIC_ITEM_KINDS.has(item.kind))) {
      return 'graphics'
    }
  }

  return 'video'
}

export function getTrackKindLabelKey(kind, role) {
  if (kind === 'text' && role === 'captions') return 'Caption Track'
  switch (kind) {
    case 'audio':
      return 'Audio Track'
    case 'text':
      return 'Text Track'
    case 'image':
      return 'Image Track'
    case 'graphics':
      return 'Graphics Track'
    default:
      return 'Video Track'
  }
}

export function getTrackKindShortKey(kind, role) {
  if (kind === 'text' && role === 'captions') return 'Captions'
  switch (kind) {
    case 'audio':
      return 'Audio'
    case 'text':
      return 'Text'
    case 'image':
      return 'Image'
    case 'graphics':
      return 'Graphics'
    default:
      return 'Video'
  }
}

export function isDefaultTrackName(name) {
  const trimmed = typeof name === 'string' ? name.trim() : ''
  return !trimmed || DEFAULT_TRACK_NAME_PATTERN.test(trimmed)
}

export function resolveTrackSourcePatchKind(trackType, displayKind) {
  if (trackType === 'audio') return 'audio'
  if ((trackType === 'video' || trackType === 'image') && (displayKind === 'video' || displayKind === 'image')) {
    return 'video'
  }
  return null
}
