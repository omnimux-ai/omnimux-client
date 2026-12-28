import { ClipDomainError } from './errors.js'
import { AUDIO_TYPES, CAPTION_ANIMATION_STYLES, EASING_TYPES, TEXT_ANIMATION_PRESETS } from '../lib/openreel-templates.js'
import { TRACK_TYPES } from './timeline/nativeProjectFields.js'
import { SHADOW_DRAFT_ACTIONS } from './timeline/shadowDraft.js'
import { objectParams } from '../lib/host-kit.js'

export const DIMENSIONS = { landscape: [1920, 1080, '16:9'], portrait: [1080, 1920, '9:16'], square: [1080, 1080, '1:1'] }

export const string = (maxLength = 160) => ({ type: 'string', minLength: 1, maxLength })
export const boolean = { type: 'boolean' }
export const seconds = { type: 'number', minimum: 0 }
export const positive = { type: 'number', exclusiveMinimum: 0 }
export const integer = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }
export const oneOf = (...choices) => ({ oneOf: choices })
export const arrayOf = (items, maxItems, minItems = 0) => ({ type: 'array', items, maxItems, minItems })
export const required = (schema) => ({ ...schema, required: true })
export const choices = (...values) => ({ type: 'string', enum: values })
export const projectIdArg = { ...string(128), description: 'Clip project ID. Omit to use the only visible editor in this conversation.' }
export const targetArgs = {
  projectId: projectIdArg,
  windowInstanceId: { ...string(), description: 'Authenticated window ID from AMBIGUOUS_TARGET when several windows match.' },
  requestId: { ...string(128), description: 'Reuse this ID with the same arguments to recover the original result after a timeout.' },
}
export const bindingArgs = {
  workspaceId: { ...string(131), description: 'Canvas workspace ID. Supply both workspaceId and nodeId for an uninitialized canvas project.' },
  nodeId: string(256),
}
export const viewArgs = { view: choices('summary', 'tracks', 'clips', 'full'), trackId: string(256), clipId: string(256),
  fromSec: seconds, toSec: seconds,
  draftId: { ...string(128), description: 'Read uncommitted timeline state from an open clip_edit shadow draft.' } }
export const draftArgs = objectParams({
  action: required(choices(...SHADOW_DRAFT_ACTIONS)),
  draftId: string(128),
})
export const revisionArgs = {
  baseRevision: { ...integer, description: 'Expected revision from clip_get. Defaults to the active editor lease revision.' },
  baseRevisionEpoch: { ...integer, description: 'Expected revisionEpoch from a live clip_get for this project and window. For a new epoch, pass it explicitly or read the target editor again.' },
}
export const range = { fromSec: required(seconds), toSec: required(seconds) }
export const clipId = required(string(256))
export const trackId = required(string(256))
export const timing = { startSec: seconds, durationSec: positive, sourceInSec: seconds, sourceOutSec: seconds }
export const point = objectParams({ x: required({ type: 'number' }), y: required({ type: 'number' }) })
export const textStyleFields = {
  fontSize: positive, fontFamily: string(96), fontWeight: oneOf(string(16), positive),
  color: string(80), backgroundColor: string(80), strokeColor: string(80), strokeWidth: seconds,
  textAlign: choices('left', 'center', 'right', 'justify'), position: oneOf(string(64), point), presetId: string(80),
}
export const captionExtendedStyleFields = {
  highlightColor: string(80),
  upcomingColor: string(80),
  shadowColor: string(80),
  shadowBlur: { type: 'number', minimum: 0, maximum: 64 },
  boxPaddingX: { type: 'number', minimum: 0, maximum: 120 },
  boxPaddingY: { type: 'number', minimum: 0, maximum: 120 },
  boxRadius: { type: 'number', minimum: 0, maximum: 120 },
  safeMargin: { type: 'number', minimum: 0, maximum: 0.25 },
  animationStyle: choices(...CAPTION_ANIMATION_STYLES),
}
export const captionStyleFields = {
  fontSize: positive, fontFamily: string(96), color: string(80), backgroundColor: string(80),
  position: oneOf(string(64), point), presetId: string(80),
  strokeColor: string(80), strokeWidth: { type: 'number', minimum: 0, maximum: 64 },
  ...captionExtendedStyleFields,
}
export const subtitleWordEntry = objectParams({
  text: required(string(80)),
  startSec: required(seconds),
  endSec: required(seconds),
})
export const subtitleCueEntry = objectParams({
  id: string(256),
  text: required(string(4096)),
  startSec: required(seconds),
  endSec: required(positive),
  speaker: string(80),
  language: string(32),
  words: arrayOf(subtitleWordEntry, 500),
})
export const textFields = {
  ...textStyleFields, textStyle: objectParams(textStyleFields), content: { type: 'string', maxLength: 8192 },
  startSec: seconds, endSec: seconds, durationSec: positive,
}
export const mediaSourceFields = {
  path: { ...string(4096), description: 'Workspace-relative/absolute file path, or @inspiration/<id> / @asset/<id> virtual reference.' },
  sourceUrl: { ...string(4096), description: 'Alias of path for a workspace file or @inspiration/<id> / @asset/<id> virtual reference.' },
  inspirationId: { ...string(256), description: 'Inspiration item ID (or rival:<accountId>:<postId>) from the inspiration library.' },
  mediaKey: { ...string(64), description: 'Optional media slot key for inspirationId (defaults to video; e.g. cover, video_1).' },
  libraryAssetId: { ...string(256), description: 'Asset library ID (ast_...) for managed creative assets.' },
  fileId: { ...string(256), description: 'Optional file ID inside libraryAssetId.' },
  canvasNodeId: { ...string(256), description: 'Upstream canvas node ID inside the bound workspace.' },
  outputIndex: { ...integer, description: 'Optional output index for canvasNodeId (default 0).' },
  projectAssetId: { ...string(256), description: 'Project asset ID inside the bound canvas workspace.' },
  workspaceId: { ...string(131), description: 'Canvas workspace ID (ws_...) for canvasNodeId or projectAssetId.' },
  motionClipId: { ...string(128), description: 'Sandboxed code-motion clip ID stored in clip-vault.' },
}
export const mediaShotEntry = objectParams({
  fromSec: required(seconds),
  toSec: required(seconds),
  label: required(string(240)),
  quality: choices('good', 'ok', 'avoid'),
})
export const clipMediaSelectorFields = {
  projectId: { ...string(128), description: 'Clip project ID (use together with mediaId).' },
  mediaId: { ...string(256), description: 'Project media item ID (use together with projectId).' },
  ...mediaSourceFields,
}
export const transformFields = { opacity: { ...seconds, maximum: 1 }, position: point, scale: oneOf(positive, point), rotation: { type: 'number' } }
export const paramEntry = objectParams({
  id: required(string(80)),
  value: required(oneOf({ type: 'string', maxLength: 4000 }, { type: 'number' }, boolean, point)),
})
export const controlEntry = objectParams({
  id: required(string(80)),
  value: required(oneOf({ type: 'string', maxLength: 4000 }, { type: 'number' }, boolean)),
})
export const KEYFRAME_PROPS = ['position.x', 'position.y', 'scale.x', 'scale.y', 'rotation', 'opacity']
export const KEYFRAME_EASINGS = EASING_TYPES.filter((easing) => easing !== 'bezier')
export const SPEED_RAMP_EASINGS = KEYFRAME_EASINGS.filter((easing) => !easing.includes('Back') && !easing.includes('Elastic'))
export const TEXT_ANIM_PRESETS = TEXT_ANIMATION_PRESETS.map((preset) => preset.id)
export const EDIT_FIELDS = {
  add_track: { trackType: required(choices(...TRACK_TYPES)), name: string(256), trackId: string(256), position: integer },
  remove_track: { trackId },
  set_track_state: { trackId, muted: boolean, solo: boolean, locked: boolean, hidden: boolean, visible: boolean, gainDb: { type: 'number', minimum: -60, maximum: 12 }, name: string(256) },
  import_media: { ...mediaSourceFields, mediaId: string(256), name: string(256),
    mediaType: choices('video', 'audio', 'image'), trackId: string(256), placeOnTimeline: boolean, append: boolean, ...timing },
  relink_media: { mediaId: required(string(256)), source: required(objectParams(mediaSourceFields)), allowVersionUpdate: boolean },
  add_clip: { trackId, mediaId: required(string(256)), clipId: string(256), append: boolean, ...timing },
  trim_clip: { clipId, ...timing },
  split_clip: { clipId, atSec: required(seconds) },
  move_clip: { clipId, trackId: string(256), startSec: required(seconds) },
  remove_clip: { clipId, ripple: boolean },
  remove_range: { ...range, trackId: string(256), ripple: boolean },
  cut_silences: { trackId: string(256), minSilenceSec: seconds, silences: arrayOf(objectParams(range), 250) },
  set_volume: { clipId, volume: { ...seconds, maximum: 2 }, muted: boolean, fadeInSec: seconds, fadeOutSec: seconds, voiceIsolation: boolean },
  set_speed: { clipId, speed: required(positive) },
  set_speed_ramp: {
    clipId,
    clear: boolean,
    pitchCorrection: boolean,
    keyframes: arrayOf(objectParams({
      timeSec: required(seconds),
      speed: required({ type: 'number', minimum: 0.1, maximum: 20 }),
      easing: choices(...SPEED_RAMP_EASINGS),
    }), 20, 0),
  },
  set_grade: {
    clipId,
    reset: boolean,
    lookId: string(128),
    presetId: string(128),
    intensity: { ...seconds, maximum: 100 },
    strength: { ...seconds, maximum: 1 },
    exposure: { type: 'number', minimum: -1, maximum: 1 },
    contrast: { type: 'number', minimum: -1, maximum: 1 },
    highlights: { type: 'number', minimum: -1, maximum: 1 },
    shadows: { type: 'number', minimum: -1, maximum: 1 },
    whites: { type: 'number', minimum: -1, maximum: 1 },
    blacks: { type: 'number', minimum: -1, maximum: 1 },
    temperature: { type: 'number', minimum: -100, maximum: 100 },
    tint: { type: 'number', minimum: -100, maximum: 100 },
    saturation: { type: 'number', minimum: -1, maximum: 1 },
    vignette: { type: 'number', minimum: -1, maximum: 1 },
  },
  freeze_frame: { clipId, atSec: seconds, timelineSec: seconds, durationSec: { type: 'number', minimum: 0.05, maximum: 60 }, clear: boolean },
  reverse_clip: { clipId, reversed: boolean },
  detach_audio: { clipId, targetTrackId: string(256), audioClipId: string(256) },
  duplicate_clip: { clipId, targetTrackId: string(256), startSec: seconds, newClipId: string(256) },
  add_solid: { color: string(80), startSec: seconds, durationSec: positive, endSec: positive, opacity: { ...seconds, maximum: 1 }, trackId: string(256), clipId: string(256), name: string(120) },
  set_sequence: {
    aspectPreset: choices('16:9', '9:16', '1:1', '4:5', '21:9'),
    width: { type: 'integer', minimum: 16, maximum: 7680 },
    height: { type: 'integer', minimum: 16, maximum: 7680 },
    fps: { type: 'number', minimum: 1, maximum: 120 },
    backgroundFillMode: choices('color', 'blur'),
    backgroundColor: string(80),
  },
  set_in_out: { inSec: seconds, outSec: positive, clear: boolean },
  add_text: { clipId: string(256), trackId: string(256), kind: choices('subtitle', 'title'), ...textFields, content: required(textFields.content) },
  set_text: { clipId, ...textFields },
  set_subtitle_style: { clipId, ...textFields, ...captionExtendedStyleFields, style: objectParams(captionStyleFields) },
  add_transition: { clipId, clipBId: string(256), transitionId: string(256), transition: string(80), edge: choices('in', 'out'), durationSec: positive },
  remove_transition: { transitionId: string(256), clipId: string(256), edge: choices('in', 'out') },
  set_clip_effect: { clipId, ...transformFields, transform: objectParams(transformFields), filterId: string(100), strength: { ...seconds, maximum: 1 },
    filterIntensity: { ...seconds, maximum: 100 } },
  set_transform: {
    clipId,
    x: { type: 'number' },
    y: { type: 'number' },
    position: point,
    scale: oneOf(positive, point),
    scaleX: positive,
    scaleY: positive,
    anchor: point,
    anchorX: { type: 'number', minimum: 0, maximum: 1 },
    anchorY: { type: 'number', minimum: 0, maximum: 1 },
    rotation: { type: 'number' },
    opacity: { ...seconds, maximum: 1 },
    fitMode: choices('contain', 'cover', 'stretch', 'none'),
    crop: objectParams({
      x: required({ type: 'number', minimum: 0, maximum: 1 }),
      y: required({ type: 'number', minimum: 0, maximum: 1 }),
      width: required({ type: 'number', exclusiveMinimum: 0, maximum: 1 }),
      height: required({ type: 'number', exclusiveMinimum: 0, maximum: 1 }),
    }),
    clearCrop: boolean,
    reset: boolean,
    keyframeMode: choices('merge', 'replace'),
    keyframes: arrayOf(objectParams({
      timeSec: required(seconds),
      x: { type: 'number' },
      y: { type: 'number' },
      scale: positive,
      scaleX: positive,
      scaleY: positive,
      rotation: { type: 'number' },
      opacity: { ...seconds, maximum: 1 },
      easing: choices(...KEYFRAME_EASINGS),
    }), 32, 1),
  },
  add_graphic_instance: {
    templateId: string(128), libraryAssetId: string(256), fileId: string(256),
    instanceId: string(128), name: string(120), trackId: string(256),
    startSec: required(seconds), durationSec: positive,
    params: arrayOf(paramEntry, 64),
  },
  update_graphic_params: {
    instanceId: required(string(128)),
    params: arrayOf(paramEntry, 64),
    startSec: seconds, durationSec: positive, trackId: string(256),
  },
  remove_graphic_instance: { instanceId: required(string(128)), ungroup: boolean },
  apply_editing_template: {
    clipId: required(string(256)),
    templateId: required(string(128)),
    controls: arrayOf(controlEntry, 32),
  },
  set_keyframes: {
    clipId: required(string(256)),
    mode: choices('merge', 'replace'),
    keyframes: required(arrayOf(objectParams({
      property: required(choices(...KEYFRAME_PROPS)),
      timeSec: required(seconds),
      value: required({ type: 'number' }),
      easing: choices(...KEYFRAME_EASINGS),
    }), 64, 1)),
  },
  set_text_animation: {
    clipId: required(string(256)),
    preset: required(choices(...TEXT_ANIM_PRESETS)),
    inDurationSec: positive,
    outDurationSec: seconds,
    unit: choices('character', 'word', 'line'),
    staggerSec: seconds,
    outPreset: choices(...TEXT_ANIM_PRESETS),
  },
  import_subtitles: {
    srt: string(512_000),
    transcriptJson: string(512_000),
    cues: arrayOf(subtitleCueEntry, 2000, 1),
    mode: choices('append', 'replace'),
    captionTrackId: string(256),
    language: string(32),
    timeOffsetSec: { type: 'number', minimum: -86400, maximum: 86400 },
    ...captionStyleFields,
    style: objectParams(captionStyleFields),
  },
  set_caption_style: {
    clipId: string(256),
    clipIds: arrayOf(string(256), 500, 1),
    captionTrackId: string(256),
    ...captionStyleFields,
    style: objectParams(captionStyleFields),
  },
  cut_transcript_ranges: {
    mode: choices('ranges', 'pauses', 'fillers'),
    ranges: arrayOf(objectParams(range), 250, 1),
    captionTrackId: string(256),
    minPauseSec: { type: 'number', minimum: 0.05, maximum: 60 },
    keepPauseSec: seconds,
    fillerPhrases: arrayOf(string(64), 64, 1),
    paddingSec: { type: 'number', minimum: 0, maximum: 0.3 },
    maxCuts: { type: 'integer', minimum: 1, maximum: 250 },
  },
  set_marker: {
    markerId: string(256),
    timeSec: seconds,
    durationSec: seconds,
    label: string(120),
    color: string(80),
    comment: string(1000),
    kind: choices('comment', 'chapter', 'segmentation', 'web'),
  },
  remove_marker: {
    markerId: required(string(256)),
  },
  set_audio_ducking: {
    clipId,
    audioType: choices(...AUDIO_TYPES, 'none'),
    enabled: boolean,
    amountDb: { type: 'number', minimum: 1, maximum: 40 },
    attackMs: { type: 'number', minimum: 10, maximum: 3000 },
    releaseMs: { type: 'number', minimum: 10, maximum: 3000 },
    holdMs: { type: 'number', minimum: 0, maximum: 3000 },
  },
  sync_clips_to_beats: {
    clipIds: required(arrayOf(string(256), 100, 1)),
    beats: arrayOf(seconds, 1000, 2),
    audioClipId: string(256),
    audioStartSec: seconds,
    syncMode: choices('cut-to-beats', 'smart', 'one-per-beat', 'preserve-duration'),
    beatsPerClip: { type: 'integer', minimum: 1, maximum: 8 },
    subdivision: { type: 'integer', minimum: 1, maximum: 4 },
    offsetSec: { type: 'number', minimum: -10, maximum: 10 },
    snapToDownbeats: boolean,
  },
}
export const editUnion = oneOf(...Object.entries(EDIT_FIELDS).map(([type, fields]) => objectParams({ type: required(choices(type)), ...fields })))
export const clipEditModelOperations = {
  type: 'array',
  description: '1-100 atomic edit objects; see clip-craft skill or clip_analyze(mode="plan"|"improve") for per-op field contracts.',
  items: {
    type: 'object',
    properties: {
      type: choices(...Object.keys(EDIT_FIELDS)),
    },
    required: ['type'],
    additionalProperties: true,
  },
}

const domainSchemaKeywords = ['minimum', 'maximum', 'exclusiveMinimum', 'minLength', 'maxLength', 'minItems', 'maxItems']

// Project input schemas to the Harness vocabulary. validateValue enforces the domain bounds.
export function toHarnessParameters(schema) {
  const parameters = { ...schema }
  for (const keyword of domainSchemaKeywords) delete parameters[keyword]
  if (schema.properties) {
    parameters.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([key, child]) => [key, toHarnessParameters(child)]),
    )
  }
  if (schema.items) parameters.items = toHarnessParameters(schema.items)
  if (schema.oneOf) parameters.oneOf = schema.oneOf.map(toHarnessParameters)
  return parameters
}

export function validateValue(value, schema, field) {
  if (schema.oneOf) {
    const operationSchemas = schema.oneOf.filter((option) => option.properties?.type?.enum)
    if (operationSchemas.length) {
      const match = operationSchemas.find((option) => option.properties.type.enum.includes(value?.type))
      if (match) return validateValue(value, match, field)
      throw ClipDomainError.invalidJson(`${field}.type is not a supported edit operation.`)
    }
    const matches = schema.oneOf.filter((option) => {
      try { validateValue(value, option, field); return true } catch { return false }
    })
    if (matches.length === 1) return
  } else if (schema.type === 'object') {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (schema.additionalProperties === true && !schema.properties) {
        return
      }
      for (const key of schema.required ?? []) {
        if (!Object.hasOwn(value, key) || value[key] === undefined) throw ClipDomainError.invalidJson(`${field}.${key} is required.`)
      }
      for (const [key, child] of Object.entries(value)) {
        if (!Object.hasOwn(schema.properties, key)) {
          if (/^(?:approved|trusted|expressions?|sourcecode|script|code|shader|motioncompositions|motioninstances)$/i.test(key.replace(/[_-]/g, ''))) {
            throw new ClipDomainError('motion-expression-denied', 'Motion code and approval fields are unavailable in Clip tools.')
          }
          throw ClipDomainError.invalidJson(`${field} contains an unsupported field "${key}".`)
        }
        if (child !== undefined) validateValue(child, schema.properties[key], `${field}.${key}`)
      }
      return
    }
  } else if (schema.type === 'array') {
    if (Array.isArray(value) && value.length >= schema.minItems && value.length <= schema.maxItems) {
      value.forEach((item, index) => validateValue(item, schema.items, `${field}[${index}]`))
      return
    }
    if (!Array.isArray(value)) throw ClipDomainError.invalidJson(`${field} must be an array.`)
    throw ClipDomainError.invalidJson(`${field} must be an array of ${schema.minItems} to ${schema.maxItems} items.`)
  } else if (schema.type === 'string') {
    if (typeof value === 'string' && value.length >= (schema.minLength ?? 0) && value.length <= (schema.maxLength ?? Infinity)
      && (!schema.enum || schema.enum.includes(value))) return
    if (typeof value !== 'string') throw ClipDomainError.invalidJson(`${field} must be a string.`)
    if (schema.enum && !schema.enum.includes(value)) {
      throw ClipDomainError.invalidJson(`${field} must be one of: ${schema.enum.join(', ')}.`)
    }
    throw ClipDomainError.invalidJson(`${field} must be a string between ${schema.minLength ?? 0} and ${schema.maxLength ?? Infinity} characters.`)
  } else if (schema.type === 'boolean') {
    if (typeof value === 'boolean') return
    throw ClipDomainError.invalidJson(`${field} must be a boolean.`)
  } else {
    const kind = schema.type === 'integer' ? 'an integer' : 'a finite number'
    const isValidType = Number.isFinite(value) && (schema.type !== 'integer' || Number.isSafeInteger(value))
    if (isValidType && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity) && value > (schema.exclusiveMinimum ?? -Infinity)) return
    if (!isValidType) throw ClipDomainError.invalidJson(`${field} must be ${kind}.`)
    if (schema.minimum !== undefined && schema.maximum !== undefined) {
      throw ClipDomainError.invalidJson(`${field} must be ${kind} between ${schema.minimum} and ${schema.maximum} (received ${value}).`)
    }
    if (schema.exclusiveMinimum !== undefined && schema.maximum !== undefined) {
      throw ClipDomainError.invalidJson(`${field} must be greater than ${schema.exclusiveMinimum} and at most ${schema.maximum} (received ${value}).`)
    }
    if (schema.minimum !== undefined) {
      throw ClipDomainError.invalidJson(`${field} must be at least ${schema.minimum} (received ${value}).`)
    }
    if (schema.exclusiveMinimum !== undefined) {
      throw ClipDomainError.invalidJson(`${field} must be greater than ${schema.exclusiveMinimum} (received ${value}).`)
    }
    if (schema.maximum !== undefined) {
      throw ClipDomainError.invalidJson(`${field} must be at most ${schema.maximum} (received ${value}).`)
    }
  }
  throw ClipDomainError.invalidJson(`${field} has an invalid value.`)
}
