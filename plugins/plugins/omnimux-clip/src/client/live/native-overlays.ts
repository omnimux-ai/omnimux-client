import { FILTER_PRESETS } from '../openreel/core/video/filter-presets'
import { DEFAULT_HSL, DEFAULT_TONE, DEFAULT_VIGNETTE, isNeutralColorGrading } from '../openreel/core/video/color-grading-defaults'
import type { ClipColorGrading } from '../openreel/core/video/color-grading-engine'
import { DEFAULT_SHAPE_STYLE, type ShapeClip } from '../openreel/core/graphics/types'
import { getTimelineItemCapabilities } from '../openreel/core/timeline/timeline-items'
import { graphicInstanceOfClip } from '../openreel/core/graphic-templates/instances'
import { createDefaultAnimation, TEXT_ANIMATION_PRESETS } from '../openreel/core/text/text-animation-presets'
import { CAPTION_ANIMATION_STYLES } from '../openreel/core/text/caption-animation-renderer'
import { EASING_TYPES, type CaptionAnimationStyle, type EasingType, type Effect, type Keyframe, type Subtitle, type SubtitleStyle, type Transform } from '../openreel/core/types/timeline'
import { TitleEngine } from '../openreel/core/text/title-engine'
import { SUBTITLE_STYLE_PRESETS } from '../openreel/core/text/subtitle-engine'
import type { TextAnimation, TextAnimationPreset, TextStyle } from '../openreel/core/text/types'
import { filterPresetEffectsForPreview } from '../openreel/web/services/filter-preset-application'
import { ClipDomainError } from '../../errors.js'
import { EPS } from '../openreel/core/editing/timeline-tool-edit'
import { boolean, cssColor, fields, invalid, number, onlyKeys, seconds, text, type Fields } from './native-input'
import { addTrack, clearOverwriteRange, findFreeTrackId, requireItem, requireNewItemId, requirePlacement, requireTrack, type NativeDraft } from './native-timeline'

const styleKeys = [
  'fontSize', 'fontFamily', 'fontWeight', 'color', 'strokeColor', 'strokeWidth', 'backgroundColor', 'textAlign',
  'position', 'presetId', 'preset', 'content',
  'highlightColor', 'upcomingColor', 'shadowColor', 'shadowBlur', 'boxPaddingX', 'boxPaddingY', 'boxRadius', 'safeMargin',
  'animationStyle',
] as const

const captionNestedKeys = [
  'fontSize', 'fontFamily', 'color', 'backgroundColor', 'position', 'presetId', 'preset',
  'highlightColor', 'upcomingColor', 'strokeColor', 'strokeWidth',
  'shadowColor', 'shadowBlur', 'boxPaddingX', 'boxPaddingY', 'boxRadius', 'safeMargin', 'animationStyle',
] as const

const captionOnlyKeys = [
  'highlightColor', 'upcomingColor', 'shadowColor', 'shadowBlur', 'boxPaddingX', 'boxPaddingY', 'boxRadius', 'safeMargin',
] as const

export function normalizeColor(value: unknown, key: string): string {
  return cssColor(value, key)
}

function parseFontFamily(value: unknown): string {
  const family = text(value, 'fontFamily', 96)
  if (!/^[\p{L}\p{N}_ ,.'"-]+$/u.test(family)) invalid('Choose a font family name')
  return family
}

function resolveSubtitlePreset(presetValue: unknown): SubtitleStyle | undefined {
  if (presetValue === undefined) return undefined
  const presetName = presetValue === 'subtitle' ? 'default' : presetValue
  if (typeof presetName !== 'string' || !Object.hasOwn(SUBTITLE_STYLE_PRESETS, presetName)) {
    invalid('Choose an OpenReel subtitle preset')
  }
  return SUBTITLE_STYLE_PRESETS[presetName]
}

export function parseCaptionStylePatch(operation: Fields, allowedKeys: readonly string[] = captionNestedKeys): {
  stylePatch: { -readonly [K in keyof SubtitleStyle]?: SubtitleStyle[K] }
  animationStyle?: CaptionAnimationStyle
  positionPoint?: Transform['position']
} {
  const rawNested = operation.textStyle ?? operation.style
  const nested = rawNested === undefined ? {} : fields(rawNested, 'caption style')
  onlyKeys(nested, allowedKeys, 'caption style')
  const input: Fields = { ...operation, ...nested }
  const preset = resolveSubtitlePreset(input.presetId ?? input.preset)
  const stylePatch: { -readonly [K in keyof SubtitleStyle]?: SubtitleStyle[K] } = preset ? { ...preset } : {}

  if (input.fontFamily !== undefined) stylePatch.fontFamily = parseFontFamily(input.fontFamily)
  if (input.fontSize !== undefined) stylePatch.fontSize = number(input.fontSize, 'fontSize', 1, 800)
  for (const key of ['color', 'backgroundColor', 'highlightColor', 'upcomingColor', 'strokeColor', 'shadowColor'] as const) {
    if (input[key] !== undefined) stylePatch[key] = normalizeColor(input[key], key)
  }
  if (input.strokeWidth !== undefined) stylePatch.strokeWidth = number(input.strokeWidth, 'strokeWidth', 0, 64)
  if (input.shadowBlur !== undefined) stylePatch.shadowBlur = number(input.shadowBlur, 'shadowBlur', 0, 64)
  if (input.boxPaddingX !== undefined) stylePatch.boxPaddingX = number(input.boxPaddingX, 'boxPaddingX', 0, 120)
  if (input.boxPaddingY !== undefined) stylePatch.boxPaddingY = number(input.boxPaddingY, 'boxPaddingY', 0, 120)
  if (input.boxRadius !== undefined) stylePatch.boxRadius = number(input.boxRadius, 'boxRadius', 0, 120)
  if (input.safeMargin !== undefined) stylePatch.safeMargin = number(input.safeMargin, 'safeMargin', 0, 0.25)

  let positionPoint: Transform['position'] | undefined
  const placement = input.position
  if (placement === 'top' || placement === 'center' || placement === 'bottom') {
    stylePatch.position = placement
  } else if (placement !== undefined) {
    const point = fields(placement, 'position')
    onlyKeys(point, ['x', 'y'], 'position')
    const parseNorm = (value: unknown, field: string) => {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.05 || value > 0.95) {
        invalid(`${field} must be a normalized 0.05..0.95 canvas fraction (0.5=center, not pixels)`)
      }
      return value
    }
    positionPoint = { x: parseNorm(point.x, 'position.x'), y: parseNorm(point.y, 'position.y') }
  }

  let animationStyle: CaptionAnimationStyle | undefined
  if (input.animationStyle !== undefined) {
    const candidate = input.animationStyle as CaptionAnimationStyle
    if (!(CAPTION_ANIMATION_STYLES as readonly string[]).includes(candidate)) {
      invalid('Choose an OpenReel caption animationStyle')
    }
    animationStyle = candidate
  }

  return { stylePatch, animationStyle, positionPoint }
}

function textStyle(operation: Fields): {
  style: Partial<TextStyle>
  captionPatch: ReturnType<typeof parseCaptionStylePatch>['stylePatch']
  animationStyle?: CaptionAnimationStyle
  content: unknown
  position?: Transform['position']
  hasCaptionOnlyFields: boolean
} {
  const options = operation.textStyle ?? operation.style
  const nested = options === undefined ? {} : fields(options, 'text style')
  onlyKeys(nested, styleKeys, 'text style')
  const input: Fields = { ...operation, ...nested }
  const { stylePatch, animationStyle, positionPoint } = parseCaptionStylePatch(operation, styleKeys)
  const hasCaptionOnlyFields = animationStyle !== undefined || captionOnlyKeys.some((key) => input[key] !== undefined)

  const style: { -readonly [K in keyof TextStyle]?: TextStyle[K] } = {
    ...(stylePatch.fontFamily !== undefined ? { fontFamily: stylePatch.fontFamily } : {}),
    ...(stylePatch.fontSize !== undefined ? { fontSize: stylePatch.fontSize } : {}),
    ...(stylePatch.color !== undefined ? { color: stylePatch.color } : {}),
    ...(stylePatch.strokeColor !== undefined ? { strokeColor: stylePatch.strokeColor } : {}),
    ...(stylePatch.strokeWidth !== undefined ? { strokeWidth: stylePatch.strokeWidth } : {}),
    ...(stylePatch.backgroundColor !== undefined ? { backgroundColor: stylePatch.backgroundColor } : {}),
  }
  if (input.fontWeight !== undefined) {
    const weight = typeof input.fontWeight === 'string' && /^\d00$/.test(input.fontWeight) ? Number(input.fontWeight) : input.fontWeight
    if (weight === 'normal' || weight === 'bold' || (typeof weight === 'number' && weight >= 100 && weight <= 900 && weight % 100 === 0)) {
      style.fontWeight = weight as TextStyle['fontWeight']
    } else invalid('Choose a supported font weight')
  }
  if (input.textAlign !== undefined) {
    const alignment = input.textAlign as TextStyle['textAlign']
    if (!['left', 'center', 'right', 'justify'].includes(alignment)) invalid('Choose a text alignment')
    style.textAlign = alignment
  }
  const presetPlacement = stylePatch.position
  const position = positionPoint ?? (presetPlacement
    ? { x: 0.5, y: presetPlacement === 'top' ? 0.15 : presetPlacement === 'center' ? 0.5 : 0.85 }
    : undefined)
  return { style, captionPatch: stylePatch, animationStyle, content: input.content ?? operation.text, position, hasCaptionOnlyFields }
}

async function editCue(draft: NativeDraft, cue: Subtitle, operation: Fields,
  { style, captionPatch, animationStyle, content, position }: ReturnType<typeof textStyle>,
  { start, duration, end }: { start?: number; duration?: number; end?: number }) {
  if (cue.captionTrackId && draft.project.timeline.tracks.some(track => track.id === cue.captionTrackId)) requireTrack(draft.project, cue.captionTrackId)
  if (operation.trackId !== undefined && operation.trackId !== cue.captionTrackId) invalid('Use the captions editor to move this cue to another caption track')
  const startTime = start ?? cue.startTime
  const length = end !== undefined ? end - startTime : duration ?? cue.endTime - cue.startTime
  if (!(length > 0) || !Number.isFinite(startTime + length)) invalid('Provide a valid subtitle interval')
  if (end !== undefined && duration !== undefined && Math.abs(length - duration) > 1e-7) invalid('Duration must match the text interval')
  const { textAlign, fontWeight } = style
  if (fontWeight !== undefined || textAlign === 'justify') invalid('The native caption style does not support this font weight or alignment')
  const subtitleText = content === undefined ? cue.text : text(content, 'content', 8192)
  const endTime = startTime + length
  const changedWords = subtitleText !== cue.text || startTime !== cue.startTime || endTime !== cue.endTime
  const cueSettings: Subtitle['cueSettings'] = position || textAlign ? {
    ...cue.cueSettings,
    ...(textAlign ? { align: textAlign } : {}),
    ...(position ? { snapToLines: false, line: position.y * 100, lineAlign: 'center', position: position.x * 100, positionAlign: 'center' } : {}),
  } : cue.cueSettings
  const subtitle: Subtitle = {
    ...cue, text: subtitleText, startTime, endTime, cueSettings,
    ...(changedWords ? { words: undefined } : {}),
    ...(animationStyle !== undefined ? { animationStyle } : {}),
    ...(Object.keys(captionPatch).length ? { style: { ...SUBTITLE_STYLE_PRESETS.default, ...cue.style, ...captionPatch } } : {}),
  }
  await draft.action('subtitle/replace', { subtitleId: cue.id, subtitle })
  return { clipId: cue.id, trackId: cue.captionTrackId, startSec: startTime, durationSec: length, coordinateSpace: 'normalized-0-1' }
}

export async function editText(draft: NativeDraft, operation: Fields) {
  const { project } = draft
  const create = operation.type === 'add_text' || operation.type === 'add_clip' || operation.clipId === undefined
  const options = textStyle(operation)
  const { style, content, position, hasCaptionOnlyFields } = options
  const start = seconds(operation, 'startSec', 'startTimeMs')
  const duration = seconds(operation, 'durationSec', 'durationMs')
  const end = seconds(operation, 'endSec', 'endTimeMs')
  if (operation.kind !== undefined && operation.kind !== 'title' && operation.kind !== 'subtitle' && operation.kind !== 'caption') invalid('kind must be title or subtitle')
  const title = operation.kind === 'title'
  if (create) {
    if (hasCaptionOnlyFields) invalid('Use import_subtitles or set_caption_style for caption animation and highlight styling')
    const id = requireNewItemId(project, operation.clipId)
    const textValue = text(content ?? operation.name, 'content', 8192)
    if (!textValue.trim()) invalid('Text content is required')
    const trackId = operation.trackId ?? project.timeline.tracks.find(track => !track.locked && !track.hidden
      && (title ? track.type === 'graphics' : track.role === 'captions' || track.name === 'Captions'))?.id
      ?? (await addTrack(draft, { trackType: title ? 'graphics' : 'text' }, title ? undefined : 'captions')).trackId
    const track = requireTrack(draft.project, trackId)
    const startTime = start ?? 0
    const length = end !== undefined ? end - startTime : duration ?? 3
    if (end !== undefined && duration !== undefined && Math.abs(length - duration) > 1e-7) invalid('Duration must match the text interval')
    if (!Number.isFinite(startTime + length) || length <= EPS) invalid('The clip must have a positive, finite duration')
    const overwrite = boolean(operation.overwrite, 'overwrite') === true
    const overwritten = overwrite ? clearOverwriteRange(draft, track.id, startTime, length) : undefined
    requirePlacement(draft.project, track.id, startTime, length)
    const clip = new TitleEngine().createTextClip({
      id, trackId: track.id, text: textValue, startTime, duration: length, style,
      transform: { position: position ?? { x: 0.5, y: title ? 0.5 : 0.85 } },
      metadata: title ? undefined : { wrapWidthRatio: 0.9 },
    })
    await draft.action('text/create', { clip })
    return { clipId: id, trackId: track.id, created: true, startSec: startTime, durationSec: length, coordinateSpace: 'normalized-0-1', ...(overwritten ? { overwritten } : {}) }
  }
  const cue = project.timeline.subtitles.find(item => item.id === operation.clipId)
  if (cue) return editCue(draft, cue, operation, options, { start, duration, end })
  if (hasCaptionOnlyFields) invalid('Use import_subtitles or set_caption_style for caption animation and highlight styling')
  const target = requireItem(project, operation.clipId)
  if (target.kind !== 'text') invalid('Choose an editable subtitle or title clip')
  if (graphicInstanceOfClip(project, target.item.id)) {
    throw new ClipDomainError('graphic-member-readonly', 'Update this graphic through update_graphic_params or ungroup it first.')
  }
  if (operation.trackId !== undefined && operation.trackId !== target.trackId) invalid('Use move_clip to change the text track')
  const clip = target.item
  const startTime = start ?? clip.startTime
  const length = end !== undefined ? end - startTime : duration ?? clip.duration
  if (end !== undefined && duration !== undefined && Math.abs(length - duration) > 1e-7) invalid('Duration must match the text interval')
  if (start !== undefined || duration !== undefined || end !== undefined) requirePlacement(project, clip.trackId, startTime, length, [clip.id])
  const next = {
    startTime, duration: length,
    ...(content === undefined ? {} : { text: text(content, 'content', 8192) }),
    style: { ...clip.style, ...style },
    ...(position ? { transform: { ...clip.transform, position } } : {}),
  }
  await draft.action('text/update', { clipId: clip.id, updates: next })
  return { clipId: clip.id, trackId: clip.trackId, startSec: startTime, durationSec: length, coordinateSpace: 'normalized-0-1' }
}

function pair(value: unknown, property: string, min: number, max: number): { x: number; y: number } {
  const options = fields(value, property)
  onlyKeys(options, ['x', 'y'], property)
  return { x: number(options.x, `${property}.x`, min, max), y: number(options.y, `${property}.y`, min, max) }
}

async function applyFilterPresetEffects(
  draft: NativeDraft,
  clip: { id: string; effects: Effect[] },
  filterIdValue: unknown,
  strength: unknown,
  intensityValue: unknown,
) {
  const current = clip.effects.find(effect => effect.metadata?.filterPreset)?.metadata?.filterPreset
  if (filterIdValue === 'none') {
    const kept = clip.effects.filter(effect => !effect.metadata?.filterPreset)
    await draft.action('effect/setStack', { clipId: clip.id, effects: kept })
    return { presetId: 'none' }
  }
  const resolvedId = filterIdValue ?? current?.presetId
  const preset = FILTER_PRESETS.find(candidate => candidate.id === resolvedId)
  if (!preset) invalid('Choose a built-in OpenReel filter preset')
  const intensity = strength !== undefined ? number(strength, 'filter strength', 0, 1) * 100
    : intensityValue === undefined ? 100 : number(intensityValue, 'filter intensity', 0, 100)
  const applicationId = current?.applicationId ?? crypto.randomUUID()
  const group = filterPresetEffectsForPreview(preset, intensity).map((effect, index): Effect => ({
    ...effect,
    id: clip.effects.find(old => old.metadata?.filterPreset?.applicationId === applicationId && old.type === effect.type
      && old.metadata.filterPreset.index === index)?.id ?? crypto.randomUUID(),
    enabled: true,
    metadata: { filterPreset: { presetId: preset.id, applicationId, index } },
  }))
  const first = clip.effects.findIndex(effect => effect.metadata?.filterPreset?.applicationId === applicationId)
  const effects = clip.effects.filter(effect => effect.metadata?.filterPreset?.applicationId !== applicationId)
  effects.splice(first < 0 ? effects.length : first, 0, ...group)
  await draft.action('effect/setStack', { clipId: clip.id, effects })
  return { presetId: preset.id, intensity }
}

export async function setClipEffect(draft: NativeDraft, operation: Fields) {
  const item = requireItem(draft.project, operation.clipId)
  if (item.kind !== 'media' || !getTimelineItemCapabilities(item).visual) invalid('Choose a visual media clip')
  const options = operation.transform === undefined ? operation : fields(operation.transform, 'transform')
  if (options !== operation) onlyKeys(options, ['opacity', 'scale', 'position', 'rotation'], 'transform')
  const transform = { ...item.item.transform }
  if (options.opacity !== undefined) transform.opacity = number(options.opacity, 'opacity', 0, 1)
  if (options.rotation !== undefined) transform.rotation = number(options.rotation, 'rotation', -3600, 3600)
  if (options.scale !== undefined) {
    transform.scale = typeof options.scale === 'number'
      ? { x: number(options.scale, 'scale', 0.01, 100), y: options.scale } : pair(options.scale, 'scale', 0.01, 100)
  }
  if (options.position !== undefined) transform.position = pair(options.position, 'position', -100000, 100000)
  const filter = operation.filter === undefined || typeof operation.filter === 'string' ? {} : fields(operation.filter, 'filter')
  onlyKeys(filter, ['id', 'presetId', 'intensity', 'strength'], 'filter')
  const filterId = (typeof operation.filter === 'string' ? operation.filter : undefined) ?? operation.filterId ?? operation.filterPresetId ?? filter.presetId ?? filter.id
  const intensityValue = operation.filterIntensity ?? operation.intensity ?? filter.intensity
  const strength = operation.strength ?? filter.strength
  const hasFilter = filterId !== undefined || intensityValue !== undefined || strength !== undefined
  const hasTransform = ['opacity', 'rotation', 'scale', 'position'].some(key => options[key] !== undefined)
  if (!hasFilter && !hasTransform) invalid('Provide a static transform or filter parameter')
  if (hasTransform) await draft.action('transform/update', { clipId: item.id, transform })
  if (hasFilter) await applyFilterPresetEffects(draft, item.item, filterId, strength, intensityValue)
  return { clipId: item.id }
}

const KEYFRAME_PROPERTY_BOUNDS: Record<string, readonly [number, number]> = {
  'position.x': [-100_000, 100_000],
  'position.y': [-100_000, 100_000],
  'scale.x': [0.01, 100],
  'scale.y': [0.01, 100],
  rotation: [-3600, 3600],
  opacity: [0, 1],
}
const VALID_EASINGS = new Set<string>(EASING_TYPES.filter((easing) => easing !== 'bezier'))
const VALID_TEXT_PRESETS = new Set<string>(TEXT_ANIMATION_PRESETS.map((preset) => preset.id))
const TEXT_ANIMATION_UNITS = new Set(['character', 'word', 'line'])

async function applyKeyframesToItem(
  draft: NativeDraft,
  item: ReturnType<typeof requireItem>,
  mode: unknown,
  entries: Array<{ property: string; timeSec: unknown; value: unknown; easing?: unknown }>,
) {
  if (mode !== 'merge' && mode !== 'replace') invalid('mode must be merge or replace')
  const duration = item.item.duration
  const incoming: Keyframe[] = entries.map((entry) => {
    const property = text(entry.property, 'property', 64)
    const bounds = KEYFRAME_PROPERTY_BOUNDS[property]
    if (!bounds) {
      throw new ClipDomainError('keyframe-out-of-range', `Unsupported keyframe property "${property}"`)
    }
    if (typeof entry.timeSec !== 'number' || !Number.isFinite(entry.timeSec) || entry.timeSec < 0 || entry.timeSec > duration + 1e-6) {
      throw new ClipDomainError('keyframe-out-of-range', `Keyframe timeSec ${String(entry.timeSec)} is outside [0, ${duration}]`)
    }
    const time = Math.min(duration, Math.max(0, entry.timeSec))
    if (typeof entry.value !== 'number' || !Number.isFinite(entry.value) || entry.value < bounds[0] || entry.value > bounds[1]) {
      throw new ClipDomainError('keyframe-out-of-range', `Keyframe value ${String(entry.value)} for ${property} must be between ${bounds[0]} and ${bounds[1]}`)
    }
    const easingRaw = entry.easing ?? 'ease-in-out'
    if (typeof easingRaw !== 'string' || !VALID_EASINGS.has(easingRaw)) {
      invalid(`Unsupported easing "${String(easingRaw)}"`)
    }
    return {
      id: crypto.randomUUID(),
      time,
      property,
      value: entry.value,
      easing: easingRaw as EasingType,
    }
  })

  const base: Keyframe[] = mode === 'replace' ? [] : [...(item.item.keyframes ?? [])]
  for (const kf of incoming) {
    const existingIndex = base.findIndex((candidate) => candidate.property === kf.property && Math.abs(candidate.time - kf.time) < 1e-4)
    if (existingIndex >= 0) base[existingIndex] = kf
    else base.push(kf)
  }
  const nextKeyframes = base.sort((left, right) => left.property.localeCompare(right.property) || left.time - right.time)

  if (item.kind === 'media') {
    await draft.action('keyframe/setAll', { clipId: item.id, keyframes: nextKeyframes })
  } else if (item.kind === 'text') {
    await draft.action('text/update', { clipId: item.id, updates: { keyframes: nextKeyframes } })
  } else if (item.kind === 'shape') {
    await draft.action('shape/update', { clipId: item.id, updates: { keyframes: nextKeyframes } })
  } else {
    await draft.action('svg/update', { clipId: item.id, updates: { keyframes: nextKeyframes } })
  }
  return { clipId: item.id, keyframeCount: nextKeyframes.length }
}

export async function setKeyframes(draft: NativeDraft, operation: Fields) {
  const item = requireItem(draft.project, operation.clipId)
  const supported = (item.kind === 'media' && getTimelineItemCapabilities(item).visual)
    || item.kind === 'text' || item.kind === 'shape' || item.kind === 'svg'
  if (!supported) invalid('Choose a visual media, text, shape, or svg clip')
  if (item.kind !== 'media' && graphicInstanceOfClip(draft.project, item.id)) {
    throw new ClipDomainError('graphic-member-readonly', 'Update this graphic through update_graphic_params or ungroup it first.')
  }

  const mode = operation.mode ?? 'merge'
  if (mode !== 'merge' && mode !== 'replace') invalid('mode must be merge or replace')
  if (!Array.isArray(operation.keyframes) || operation.keyframes.length === 0 || operation.keyframes.length > 64) {
    invalid('keyframes must be an array of 1 to 64 keyframes')
  }

  const entries = operation.keyframes.map((entry, index) => {
    const kf = fields(entry, `keyframes[${index}]`)
    onlyKeys(kf, ['property', 'timeSec', 'value', 'easing'], `keyframes[${index}]`)
    return {
      property: kf.property as string,
      timeSec: kf.timeSec,
      value: kf.value,
      easing: kf.easing,
    }
  })
  return applyKeyframesToItem(draft, item, mode, entries)
}

const MEDIA_DEFAULT_TRANSFORM: Transform = {
  position: { x: 0, y: 0 },
  scale: { x: 1, y: 1 },
  rotation: 0,
  anchor: { x: 0.5, y: 0.5 },
  opacity: 1,
  fitMode: 'contain',
}

const OVERLAY_DEFAULT_TRANSFORM: Transform = {
  position: { x: 0.5, y: 0.5 },
  scale: { x: 1, y: 1 },
  rotation: 0,
  anchor: { x: 0.5, y: 0.5 },
  opacity: 1,
}

const VALID_FIT_MODES = new Set(['contain', 'cover', 'stretch', 'none'])

function normalizeCropRect(raw: unknown): NonNullable<Transform['crop']> {
  const crop = fields(raw, 'crop')
  onlyKeys(crop, ['x', 'y', 'width', 'height'], 'crop')
  const x = number(crop.x, 'crop.x', 0, 1)
  const y = number(crop.y, 'crop.y', 0, 1)
  const width = number(crop.width, 'crop.width', 1e-4, 1)
  const height = number(crop.height, 'crop.height', 1e-4, 1)
  if (x + width > 1 + 1e-6 || y + height > 1 + 1e-6) {
    invalid('crop rectangle must stay within normalized [0, 1] bounds')
  }
  return {
    x,
    y,
    width: Math.min(width, 1 - x),
    height: Math.min(height, 1 - y),
  }
}

export async function setTransform(draft: NativeDraft, operation: Fields) {
  const item = requireItem(draft.project, operation.clipId)
  const supported = (item.kind === 'media' && getTimelineItemCapabilities(item).visual)
    || item.kind === 'text' || item.kind === 'shape' || item.kind === 'svg'
  if (!supported) invalid('Choose a visual media, text, shape, or svg clip')
  if (item.kind !== 'media' && graphicInstanceOfClip(draft.project, item.id)) {
    throw new ClipDomainError('graphic-member-readonly', 'Update this graphic through update_graphic_params or ungroup it first.')
  }

  const reset = operation.reset === true
  const clearCrop = operation.clearCrop === true
  if (operation.reset !== undefined && typeof operation.reset !== 'boolean') invalid('reset must be a boolean')
  if (operation.clearCrop !== undefined && typeof operation.clearCrop !== 'boolean') invalid('clearCrop must be a boolean')
  if (clearCrop && operation.crop !== undefined) invalid('Do not pass crop with clearCrop=true')
  if (item.kind !== 'media' && (operation.fitMode !== undefined || operation.crop !== undefined || clearCrop)) {
    invalid('fitMode and crop are supported on visual media clips only')
  }
  if (operation.scale !== undefined && (operation.scaleX !== undefined || operation.scaleY !== undefined)) {
    invalid('Do not pass scale together with scaleX or scaleY')
  }
  if (operation.position !== undefined && (operation.x !== undefined || operation.y !== undefined)) {
    invalid('Do not pass position together with x or y')
  }
  if (operation.anchor !== undefined && (operation.anchorX !== undefined || operation.anchorY !== undefined)) {
    invalid('Do not pass anchor together with anchorX or anchorY')
  }

  const base = reset
    ? (item.kind === 'media' ? MEDIA_DEFAULT_TRANSFORM : OVERLAY_DEFAULT_TRANSFORM)
    : (item.item.transform ?? (item.kind === 'media' ? MEDIA_DEFAULT_TRANSFORM : OVERLAY_DEFAULT_TRANSFORM))

  const nextPosition = { ...(base.position ?? (item.kind === 'media' ? { x: 0, y: 0 } : { x: 0.5, y: 0.5 })) }
  const nextScale = { ...(base.scale ?? { x: 1, y: 1 }) }
  const nextAnchor = { ...(base.anchor ?? { x: 0.5, y: 0.5 }) }
  let nextRotation = base.rotation ?? 0
  let nextOpacity = base.opacity ?? 1
  let nextFitMode = base.fitMode
  let nextCrop = base.crop

  let hasStaticChange = reset || clearCrop
  if (operation.position !== undefined) {
    const pos = pair(operation.position, 'position', -100000, 100000)
    nextPosition.x = pos.x
    nextPosition.y = pos.y
    hasStaticChange = true
  }
  if (operation.x !== undefined) { nextPosition.x = number(operation.x, 'x', -100000, 100000); hasStaticChange = true }
  if (operation.y !== undefined) { nextPosition.y = number(operation.y, 'y', -100000, 100000); hasStaticChange = true }
  if (operation.scale !== undefined) {
    if (typeof operation.scale === 'number') {
      const uniform = number(operation.scale, 'scale', 0.01, 100)
      nextScale.x = uniform
      nextScale.y = uniform
    } else {
      const sc = pair(operation.scale, 'scale', 0.01, 100)
      nextScale.x = sc.x
      nextScale.y = sc.y
    }
    hasStaticChange = true
  }
  if (operation.scaleX !== undefined) { nextScale.x = number(operation.scaleX, 'scaleX', 0.01, 100); hasStaticChange = true }
  if (operation.scaleY !== undefined) { nextScale.y = number(operation.scaleY, 'scaleY', 0.01, 100); hasStaticChange = true }
  if (operation.anchor !== undefined) {
    const anc = pair(operation.anchor, 'anchor', 0, 1)
    nextAnchor.x = anc.x
    nextAnchor.y = anc.y
    hasStaticChange = true
  }
  if (operation.anchorX !== undefined) { nextAnchor.x = number(operation.anchorX, 'anchorX', 0, 1); hasStaticChange = true }
  if (operation.anchorY !== undefined) { nextAnchor.y = number(operation.anchorY, 'anchorY', 0, 1); hasStaticChange = true }
  if (operation.rotation !== undefined) { nextRotation = number(operation.rotation, 'rotation', -3600, 3600); hasStaticChange = true }
  if (operation.opacity !== undefined) { nextOpacity = number(operation.opacity, 'opacity', 0, 1); hasStaticChange = true }
  if (operation.fitMode !== undefined) {
    const mode = text(operation.fitMode, 'fitMode', 32)
    if (!VALID_FIT_MODES.has(mode)) invalid('fitMode must be contain, cover, stretch, or none')
    nextFitMode = mode as Transform['fitMode']
    hasStaticChange = true
  }
  if (clearCrop) {
    nextCrop = undefined
  } else if (operation.crop !== undefined) {
    nextCrop = normalizeCropRect(operation.crop)
    hasStaticChange = true
  }

  const keyframeMode = operation.keyframeMode ?? 'merge'
  if (keyframeMode !== 'merge' && keyframeMode !== 'replace') invalid('keyframeMode must be merge or replace')
  const expandedKeyframes: Array<{ property: string; timeSec: number; value: number; easing?: EasingType }> = []
  if (operation.keyframes !== undefined) {
    if (!Array.isArray(operation.keyframes) || operation.keyframes.length === 0 || operation.keyframes.length > 32) {
      invalid('keyframes must be a non-empty array of up to 32 transform keyframes')
    }
    for (let index = 0; index < operation.keyframes.length; index++) {
      const kf = fields(operation.keyframes[index], `keyframes[${index}]`)
      onlyKeys(kf, ['timeSec', 'x', 'y', 'scale', 'scaleX', 'scaleY', 'rotation', 'opacity', 'easing'], `keyframes[${index}]`)
      if (kf.scale !== undefined && (kf.scaleX !== undefined || kf.scaleY !== undefined)) {
        invalid(`keyframes[${index}] must not combine scale with scaleX or scaleY`)
      }
      if (typeof kf.timeSec !== 'number' || !Number.isFinite(kf.timeSec) || kf.timeSec < 0 || kf.timeSec > item.item.duration + 1e-6) {
        throw new ClipDomainError('keyframe-out-of-range', `Keyframe timeSec ${String(kf.timeSec)} is outside [0, ${item.item.duration}]`)
      }
      const timeSec = Math.min(item.item.duration, Math.max(0, kf.timeSec))
      const easingRaw = kf.easing ?? 'ease-in-out'
      if (typeof easingRaw !== 'string' || !VALID_EASINGS.has(easingRaw)) {
        invalid(`Unsupported easing "${String(easingRaw)}"`)
      }
      const easing = easingRaw as EasingType
      const candidates: Array<[string, unknown]> = []
      if (kf.x !== undefined) candidates.push(['position.x', kf.x])
      if (kf.y !== undefined) candidates.push(['position.y', kf.y])
      if (kf.scale !== undefined) {
        candidates.push(['scale.x', kf.scale], ['scale.y', kf.scale])
      }
      if (kf.scaleX !== undefined) candidates.push(['scale.x', kf.scaleX])
      if (kf.scaleY !== undefined) candidates.push(['scale.y', kf.scaleY])
      if (kf.rotation !== undefined) candidates.push(['rotation', kf.rotation])
      if (kf.opacity !== undefined) candidates.push(['opacity', kf.opacity])
      if (candidates.length === 0) {
        invalid(`keyframes[${index}] must specify at least one transform channel`)
      }
      for (const [property, value] of candidates) {
        const bounds = KEYFRAME_PROPERTY_BOUNDS[property]
        if (typeof value !== 'number' || !Number.isFinite(value) || value < bounds[0] || value > bounds[1]) {
          throw new ClipDomainError('keyframe-out-of-range', `Keyframe value ${String(value)} for ${property} must be between ${bounds[0]} and ${bounds[1]}`)
        }
        expandedKeyframes.push({ property, timeSec, value, easing })
      }
    }
  }

  if (!hasStaticChange && expandedKeyframes.length === 0) {
    invalid('Provide at least one transform property, reset, clearCrop, or keyframes')
  }

  const nextTransform: Transform = {
    ...base,
    position: nextPosition,
    scale: nextScale,
    anchor: nextAnchor,
    rotation: nextRotation,
    opacity: nextOpacity,
    ...(nextFitMode !== undefined ? { fitMode: nextFitMode } : {}),
    ...(nextCrop !== undefined ? { crop: nextCrop } : {}),
  }
  if (clearCrop || (reset && operation.crop === undefined)) {
    delete (nextTransform as { crop?: unknown }).crop
  }

  if (hasStaticChange) {
    if (item.kind === 'media') {
      const replace = reset || clearCrop
      await draft.action('transform/update', {
        clipId: item.id,
        transform: nextTransform,
        ...(replace ? { replace: true } : {}),
      })
    } else if (item.kind === 'text') {
      await draft.action('text/update', { clipId: item.id, updates: { transform: nextTransform } })
    } else if (item.kind === 'shape') {
      await draft.action('shape/update', { clipId: item.id, updates: { transform: nextTransform } })
    } else {
      await draft.action('svg/update', { clipId: item.id, updates: { transform: nextTransform } })
    }
  }

  let keyframeCount = 0
  if (expandedKeyframes.length > 0) {
    const kfRes = await applyKeyframesToItem(draft, item, keyframeMode, expandedKeyframes)
    keyframeCount = kfRes.keyframeCount
  }

  return {
    clipId: item.id,
    coordinateSpace: item.kind === 'media' ? 'center-px-offset' : 'normalized-0-1',
    ...(item.kind === 'media' ? { fitMode: nextTransform.fitMode ?? 'contain', hasCrop: Boolean(nextTransform.crop) } : {}),
    animated: expandedKeyframes.length > 0,
    ...(expandedKeyframes.length > 0 ? { keyframeCount } : {}),
    reset,
  }
}

export async function setTextAnimation(draft: NativeDraft, operation: Fields) {
  const item = requireItem(draft.project, operation.clipId)
  if (item.kind !== 'text') invalid('set_text_animation requires an editable text clip')
  if (graphicInstanceOfClip(draft.project, item.id)) {
    throw new ClipDomainError('graphic-member-readonly', 'Update this graphic through update_graphic_params or ungroup it first.')
  }

  const preset = text(operation.preset, 'preset', 64) as TextAnimationPreset
  if (!VALID_TEXT_PRESETS.has(preset)) invalid('Choose a supported OpenReel text animation preset')

  const outPreset = operation.outPreset === undefined ? undefined : (text(operation.outPreset, 'outPreset', 64) as TextAnimationPreset)
  if (outPreset !== undefined && !VALID_TEXT_PRESETS.has(outPreset)) invalid('Choose a supported OpenReel exit text animation preset')

  const unit = operation.unit === undefined ? undefined : (text(operation.unit, 'unit', 32) as TextAnimation['unit'])
  if (unit !== undefined && !TEXT_ANIMATION_UNITS.has(unit)) invalid('unit must be character, word, or line')

  const stagger = operation.staggerSec === undefined ? undefined : number(operation.staggerSec, 'staggerSec', 0, 2)
  const duration = item.item.duration
  const defaults = createDefaultAnimation(preset)

  let animation: TextAnimation
  if (preset === 'none' && !outPreset) {
    animation = { preset: 'none', params: {}, inDuration: 0, outDuration: 0 }
  } else {
    const inDuration = operation.inDurationSec === undefined
      ? Math.min(duration, defaults.inDuration > 0 ? defaults.inDuration : Math.min(0.4, duration))
      : number(operation.inDurationSec, 'inDurationSec', 1e-4, duration)
    const outDuration = operation.outDurationSec === undefined
      ? Math.min(Math.max(0, duration - inDuration), defaults.outDuration > 0 ? defaults.outDuration : 0.3)
      : number(operation.outDurationSec, 'outDurationSec', 0, duration)
    if (inDuration + outDuration > duration + 1e-6) {
      invalid('inDurationSec + outDurationSec must not exceed the text clip duration')
    }
    const outDefaults = outPreset ? createDefaultAnimation(outPreset) : undefined
    animation = {
      preset,
      params: defaults.params,
      inDuration,
      outDuration,
      unit: unit ?? defaults.unit,
      stagger: stagger ?? defaults.stagger,
      ...(outPreset ? {
        out: {
          preset: outPreset,
          params: outDefaults?.params ?? {},
          unit: unit ?? outDefaults?.unit ?? defaults.unit,
          stagger: stagger ?? outDefaults?.stagger ?? defaults.stagger,
        },
      } : {}),
    }
  }

  await draft.action('text/update', { clipId: item.id, updates: { animation } })
  return { clipId: item.id, preset }
}

const GRADE_TONE_KEYS = ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'] as const

export async function setGrade(draft: NativeDraft, operation: Fields) {
  const item = requireItem(draft.project, operation.clipId)
  if (item.kind !== 'media' || !getTimelineItemCapabilities(item).visual) {
    invalid('Choose a visual media clip')
  }
  const reset = operation.reset === true
  if (operation.reset !== undefined && typeof operation.reset !== 'boolean') {
    invalid('reset must be a boolean')
  }
  const rawLookId = operation.lookId ?? operation.presetId
  const lookId = rawLookId === undefined ? undefined : text(rawLookId, 'lookId', 128)
  const hasTone = GRADE_TONE_KEYS.some((key) => operation[key] !== undefined)
  const hasBalance = operation.temperature !== undefined || operation.tint !== undefined
  const hasSaturation = operation.saturation !== undefined
  const hasVignette = operation.vignette !== undefined
  const hasGradeParam = hasTone || hasBalance || hasSaturation || hasVignette
  const hasLookIntensity = operation.intensity !== undefined || operation.filterIntensity !== undefined || operation.strength !== undefined
  if (!reset && lookId === undefined && !hasGradeParam && !hasLookIntensity) {
    invalid('Provide reset, lookId, or at least one color grading adjustment')
  }

  let appliedLookId: string | undefined
  if (lookId !== undefined || hasLookIntensity) {
    const res = await applyFilterPresetEffects(draft, item.item, lookId, operation.strength, operation.intensity ?? operation.filterIntensity)
    appliedLookId = res.presetId === 'none' ? undefined : res.presetId
  } else if (reset) {
    const kept = item.item.effects.filter((effect) => !effect.metadata?.filterPreset)
    if (kept.length !== item.item.effects.length) {
      await draft.action('effect/setStack', { clipId: item.id, effects: kept })
    }
  }

  let nextGrading: ClipColorGrading = reset ? {} : structuredClone(item.item.colorGrading ?? {})
  if (hasTone) {
    const nextTone = { ...DEFAULT_TONE, ...nextGrading.tone }
    for (const key of GRADE_TONE_KEYS) {
      if (operation[key] !== undefined) {
        nextTone[key] = number(operation[key], key, -1, 1)
      }
    }
    nextGrading = { ...nextGrading, tone: nextTone }
  }
  if (hasBalance) {
    nextGrading = {
      ...nextGrading,
      ...(operation.temperature !== undefined ? { temperature: number(operation.temperature, 'temperature', -100, 100) } : {}),
      ...(operation.tint !== undefined ? { tint: number(operation.tint, 'tint', -100, 100) } : {}),
    }
  }
  if (hasSaturation) {
    const sat = number(operation.saturation, 'saturation', -1, 1)
    const baseHsl = nextGrading.hsl ?? DEFAULT_HSL
    nextGrading = {
      ...nextGrading,
      hsl: { ...baseHsl, saturation: Array(8).fill(sat) },
    }
  }
  if (hasVignette) {
    const vignette = number(operation.vignette, 'vignette', -1, 1)
    nextGrading = {
      ...nextGrading,
      vignette: { ...DEFAULT_VIGNETTE, ...nextGrading.vignette, amount: vignette },
    }
  }

  const shouldUpdateGrading = reset || hasGradeParam
  const finalGrading = isNeutralColorGrading(nextGrading) ? undefined : nextGrading
  if (shouldUpdateGrading) {
    await draft.action('clip/setColorGrading', { clipId: item.id, colorGrading: finalGrading })
  }

  return {
    clipId: item.id,
    reset,
    ...(appliedLookId ? { lookId: appliedLookId } : {}),
    hasColorGrading: finalGrading !== undefined,
  }
}

export async function addSolid(draft: NativeDraft, operation: Fields) {
  const { project } = draft
  const color = normalizeColor(operation.color ?? '#000000', 'color') // exempt-ui03: video canvas solid RGB color, not UI CSS
  const opacity = operation.opacity === undefined ? 1 : number(operation.opacity, 'opacity', 0, 1)
  const startTime = seconds(operation, 'startSec', 'startTimeMs') ?? 0
  const endTime = seconds(operation, 'endSec', 'endTimeMs')
  const explicitDuration = seconds(operation, 'durationSec', 'durationMs')
  const duration = endTime !== undefined ? endTime - startTime : (explicitDuration ?? 3)
  if (!Number.isFinite(duration) || duration <= 0) invalid('Duration must be positive')
  if (endTime !== undefined && explicitDuration !== undefined && Math.abs(duration - explicitDuration) > 1e-7) {
    invalid('Duration must match the solid interval')
  }
  const clipId = requireNewItemId(project, operation.clipId)
  const trackId = operation.trackId
    ?? findFreeTrackId(project, 'graphics', startTime, duration)
    ?? (await addTrack(draft, { trackType: 'graphics' })).trackId
  const track = requireTrack(draft.project, trackId)
  if (track.type !== 'graphics') invalid('add_solid requires a graphics track')
  const overwrite = boolean(operation.overwrite, 'overwrite') === true
  const overwritten = overwrite ? clearOverwriteRange(draft, track.id, startTime, duration) : undefined
  requirePlacement(draft.project, track.id, startTime, duration)

  const width = draft.project.settings.width || 1920
  const height = draft.project.settings.height || 1080
  const shapeSize = Math.max(1, Math.min(width, height) * 0.15)
  const name = operation.name === undefined ? undefined : text(operation.name, 'name', 120)
  const clip: ShapeClip = {
    id: clipId,
    trackId: track.id,
    type: 'shape',
    shapeType: 'rectangle',
    startTime,
    duration,
    style: {
      ...DEFAULT_SHAPE_STYLE,
      fill: { type: 'solid', color, opacity: 1 },
      stroke: { color: '#000000', width: 0, opacity: 0 }, // exempt-ui03: video canvas solid RGB color, not UI CSS
    },
    transform: {
      position: { x: 0.5, y: 0.5 },
      scale: { x: width / shapeSize, y: height / shapeSize },
      rotation: 0,
      anchor: { x: 0.5, y: 0.5 },
      opacity,
    },
    keyframes: [],
    ...(name ? { metadata: { solidName: name } } : {}),
  }
  await draft.action('shape/create', { clip })
  draft.replace(draft.project)
  return {
    clipId,
    trackId: track.id,
    color,
    startSec: startTime,
    durationSec: duration,
    opacity,
    coordinateSpace: 'normalized-0-1',
    ...(overwritten ? { overwritten } : {}),
  }
}
