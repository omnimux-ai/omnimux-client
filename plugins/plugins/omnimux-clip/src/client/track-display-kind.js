/**
 * Pure, dependency-free classification helpers for timeline track header icons and labels.
 */

const AUDIO_ROLES = new Set(['dialogue', 'music', 'effects', 'ambience'])
const EXPLICIT_NON_VIDEO_TYPES = new Set(['audio', 'text', 'image', 'graphics'])
const GRAPHIC_ITEM_KINDS = new Set(['shape', 'svg', 'sticker', 'motion', 'adjustment'])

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

export function getTrackKindShortKey(kind) {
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
