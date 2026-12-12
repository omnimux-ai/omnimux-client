import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { ClipDomainError, clipErrorValue, isClipRevision, isClipToken, safeClipLabel } from './errors.js'
import { readCanvasBinding, resolveWorkflowBinding, sameBinding } from './live/command-broker.js'
import { createHeadlessEditRunner } from './live/headlessEdit.js'
import { MAX_SNAPSHOT_FRAMES, persistSnapshot } from './live/snapshot.js'
import { authorizeClipEditOperations } from './media/authorizeToolMedia.js'
import { generateMediaContactSheet } from './media/contactSheet.js'
import { ASPECT_SHAPES, validateExportRangeRequest, validateExportReframeOptions } from './media/exportPostProcess.js'
import { validateLoudnessOptions } from './media/loudness.js'
import { createMediaIndexStore, indexMediaFile, indexProjectMedia, searchProjectMedia, validateMediaIndexOptions } from './media/mediaIndex.js'
import { compactNoteProjection, createMediaNotesStore } from './media/mediaNotes.js'
import { resolveAuthorizedMediaDigest, resolveAuthorizedMediaFile } from './media/resolveToolMedia.js'
import { reconcileProjectMedia } from './media/reconcile.js'
import { resolveFfmpegBinAsync } from './motion/ffmpegPipe.js'
import { assertProjectId, assertSha256 } from './paths.js'
import { createNativeProject } from './store/nativeProject.js'
import { AUDIO_TYPES, CAPTION_ANIMATION_STYLES, EASING_TYPES, TEXT_ANIMATION_PRESETS } from '../lib/openreel-templates.js'
import { listClipTemplates } from './templates/catalog.js'
import { builtinTemplateIds, createDefaultRecipeStore, runRecipeRead, runRecipeSave } from './recipes/store.js'
import { runRecipeExportFromProject } from './recipes/extract.js'
import { BATCH_MAX_PRODUCTS, createRecipeBatchService, runRecipeBatch } from './recipes/batch.js'
import { createMotionClipService, runMotionClipAction } from './motion/service.js'
import { analyzeProjectTranscript } from './timeline/analyzeTranscript.js'
import { IMPROVE_FOCUS_AREAS, PLAN_STYLES, buildRoughCutPlan, buildTimelineImprovements } from './timeline/autoPlanner.js'
import { projectEditResult, readFields } from './timeline/editProjection.js'
import { TRACK_TYPES, isRecord, isReferenceId, safeText, sourceProjection } from './timeline/nativeProjectFields.js'
import { diagnoseNativeProject, enrichDiagnosticsWithReconcile, nativeProjectView } from './timeline/nativeProjectView.js'
import {
  SHADOW_DRAFT_ACTIONS,
  isValidDraftId,
  sanitizeDraftSummary,
  validateDraftOption,
} from './timeline/shadowDraft.js'

const DIMENSIONS = { landscape: [1920, 1080, '16:9'], portrait: [1080, 1920, '9:16'], square: [1080, 1080, '1:1'] }

const jsonOut = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

export function objectParams(fields) {
  const properties = {}
  const required = []
  for (const [key, { required: requirement, ...spec }] of Object.entries(fields)) {
    properties[key] = Array.isArray(requirement) ? { ...spec, required: requirement } : spec
    if (requirement === true) required.push(key)
  }
  return { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false }
}

const string = (maxLength = 160) => ({ type: 'string', minLength: 1, maxLength })
const boolean = { type: 'boolean' }
const seconds = { type: 'number', minimum: 0 }
const positive = { type: 'number', exclusiveMinimum: 0 }
const integer = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }
const oneOf = (...choices) => ({ oneOf: choices })
const arrayOf = (items, maxItems, minItems = 0) => ({ type: 'array', items, maxItems, minItems })
const required = (schema) => ({ ...schema, required: true })
const choices = (...values) => ({ type: 'string', enum: values })
const projectIdArg = { ...string(128), description: 'Clip project ID. Omit to use the only visible editor in this conversation.' }
const targetArgs = {
  projectId: projectIdArg,
  windowInstanceId: { ...string(), description: 'Authenticated window ID from AMBIGUOUS_TARGET when several windows match.' },
  requestId: { ...string(128), description: 'Reuse this ID with the same arguments to recover the original result after a timeout.' },
}
const bindingArgs = {
  workspaceId: { ...string(131), description: 'Canvas workspace ID. Supply both workspaceId and nodeId for an uninitialized canvas project.' },
  nodeId: string(256),
}
const viewArgs = { view: choices('summary', 'tracks', 'clips', 'full'), trackId: string(256), clipId: string(256),
  fromSec: seconds, toSec: seconds,
  draftId: { ...string(128), description: 'Read uncommitted timeline state from an open clip_edit shadow draft.' } }
const draftArgs = objectParams({
  action: required(choices(...SHADOW_DRAFT_ACTIONS)),
  draftId: string(128),
})
const revisionArgs = {
  baseRevision: { ...integer, description: 'Expected revision from clip_get. Defaults to the active editor lease revision.' },
  baseRevisionEpoch: { ...integer, description: 'Expected revisionEpoch from a live clip_get for this project and window. For a new epoch, pass it explicitly or read the target editor again.' },
}
const range = { fromSec: required(seconds), toSec: required(seconds) }
const clipId = required(string(256))
const trackId = required(string(256))
const timing = { startSec: seconds, durationSec: positive, sourceInSec: seconds, sourceOutSec: seconds }
const point = objectParams({ x: required({ type: 'number' }), y: required({ type: 'number' }) })
const textStyleFields = {
  fontSize: positive, fontFamily: string(96), fontWeight: oneOf(string(16), positive),
  color: string(80), backgroundColor: string(80), strokeColor: string(80), strokeWidth: seconds,
  textAlign: choices('left', 'center', 'right', 'justify'), position: oneOf(string(64), point), presetId: string(80),
}
const captionExtendedStyleFields = {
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
const captionStyleFields = {
  fontSize: positive, fontFamily: string(96), color: string(80), backgroundColor: string(80),
  position: oneOf(string(64), point), presetId: string(80),
  strokeColor: string(80), strokeWidth: { type: 'number', minimum: 0, maximum: 64 },
  ...captionExtendedStyleFields,
}
const subtitleWordEntry = objectParams({
  text: required(string(80)),
  startSec: required(seconds),
  endSec: required(seconds),
})
const subtitleCueEntry = objectParams({
  id: string(256),
  text: required(string(4096)),
  startSec: required(seconds),
  endSec: required(positive),
  speaker: string(80),
  language: string(32),
  words: arrayOf(subtitleWordEntry, 500),
})
const textFields = {
  ...textStyleFields, textStyle: objectParams(textStyleFields), content: { type: 'string', maxLength: 8192 },
  startSec: seconds, endSec: seconds, durationSec: positive,
}
const mediaSourceFields = {
  path: string(4096),
  sourceUrl: string(4096),
  libraryAssetId: string(256),
  fileId: string(256),
  canvasNodeId: string(256),
  outputIndex: integer,
  projectAssetId: string(256),
  workspaceId: string(131),
  motionClipId: string(128),
}
const mediaShotEntry = objectParams({
  fromSec: required(seconds),
  toSec: required(seconds),
  label: required(string(240)),
  quality: choices('good', 'ok', 'avoid'),
})
const clipMediaSelectorFields = {
  projectId: string(128),
  mediaId: string(256),
  ...mediaSourceFields,
}
const transformFields = { opacity: { ...seconds, maximum: 1 }, position: point, scale: oneOf(positive, point), rotation: { type: 'number' } }
const paramEntry = objectParams({
  id: required(string(80)),
  value: required(oneOf({ type: 'string', maxLength: 4000 }, { type: 'number' }, boolean, point)),
})
const controlEntry = objectParams({
  id: required(string(80)),
  value: required(oneOf({ type: 'string', maxLength: 4000 }, { type: 'number' }, boolean)),
})
const KEYFRAME_PROPS = ['position.x', 'position.y', 'scale.x', 'scale.y', 'rotation', 'opacity']
const KEYFRAME_EASINGS = EASING_TYPES.filter((easing) => easing !== 'bezier')
const SPEED_RAMP_EASINGS = KEYFRAME_EASINGS.filter((easing) => !easing.includes('Back') && !easing.includes('Elastic'))
const TEXT_ANIM_PRESETS = TEXT_ANIMATION_PRESETS.map((preset) => preset.id)
const EDIT_FIELDS = {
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
const editUnion = oneOf(...Object.entries(EDIT_FIELDS).map(([type, fields]) => objectParams({ type: required(choices(type)), ...fields })))

const domainSchemaKeywords = ['minimum', 'maximum', 'exclusiveMinimum', 'minLength', 'maxLength', 'minItems', 'maxItems']

// Project input schemas to the Harness vocabulary. validateValue enforces the domain bounds.
function toHarnessParameters(schema) {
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

function validateValue(value, schema, field) {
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
          throw ClipDomainError.invalidJson(`${field} contains an unsupported field.`)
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
  } else if (schema.type === 'string') {
    if (typeof value === 'string' && value.length >= (schema.minLength ?? 0) && value.length <= (schema.maxLength ?? Infinity)
      && (!schema.enum || schema.enum.includes(value))) return
  } else if (schema.type === 'boolean') {
    if (typeof value === 'boolean') return
  } else if (Number.isFinite(value) && (schema.type !== 'integer' || Number.isSafeInteger(value))
    && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity) && value > (schema.exclusiveMinimum ?? -Infinity)) return
  throw ClipDomainError.invalidJson(`${field} has an invalid value.`)
}

function targetFor({ projectId, windowInstanceId, workspaceId, nodeId }) {
  if (windowInstanceId !== undefined && !isClipToken(windowInstanceId)) throw ClipDomainError.invalidJson('Invalid windowInstanceId.')
  if (projectId !== undefined) assertProjectId(projectId)
  const binding = workspaceId !== undefined || nodeId !== undefined
    ? readCanvasBinding(projectId, { workspaceId, nodeId, projectId }) : undefined
  return { projectId, windowInstanceId, binding }
}

function sessionOf(exec) {
  return exec?.agent?.session?.id != null ? exec.agent.session : exec?.session
}

const TRACK_FIELDS = 'id index name type locked syncLock hidden muted solo soloSafe gainDb clipCount'
const CLIP_FIELDS = 'id name trackId trackIndex trackType kind startSec endSec durationSec mediaId mediaType sourceInSec sourceOutSec speed reversed freezeFrameCount speedKeyframeCount pitchCorrection volume voiceIsolation lookPresetId solidColor audioType text graphicInstanceId keyframeCount textAnimationPreset hasEffects hasColorGrading'
const STYLE_FIELDS = 'fontFamily fontSize fontWeight color backgroundColor strokeColor strokeWidth textAlign position highlightColor upcomingColor shadowColor shadowBlur boxPaddingX boxPaddingY boxRadius safeMargin'

function readTransformProjection(raw) {
  if (!isRecord(raw)) return undefined
  const out = {}
  if (isRecord(raw.position) && Number.isFinite(raw.position.x) && Number.isFinite(raw.position.y)) {
    out.position = { x: raw.position.x, y: raw.position.y }
  }
  if (isRecord(raw.scale) && Number.isFinite(raw.scale.x) && Number.isFinite(raw.scale.y)) {
    out.scale = { x: raw.scale.x, y: raw.scale.y }
  }
  if (Number.isFinite(raw.rotation)) out.rotation = raw.rotation
  if (Number.isFinite(raw.opacity)) out.opacity = raw.opacity
  if (['contain', 'cover', 'stretch', 'none'].includes(raw.fitMode)) out.fitMode = raw.fitMode
  if (isRecord(raw.crop)
    && Number.isFinite(raw.crop.x)
    && Number.isFinite(raw.crop.y)
    && Number.isFinite(raw.crop.width)
    && Number.isFinite(raw.crop.height)) {
    out.crop = { x: raw.crop.x, y: raw.crop.y, width: raw.crop.width, height: raw.crop.height }
  }
  return out
}

function readItems(rows, keys, withStyle = false) {
  if (!Array.isArray(rows) || !rows.every(isRecord)) {
    throw new ClipDomainError('INVALID_RECEIPT', 'The native snapshot is missing its requested projection.')
  }
  return rows.map((row) => ({
    ...readFields(row, keys),
    ...(withStyle && isRecord(row.fade) ? { fade: readFields(row.fade, 'fadeInSec fadeOutSec') } : {}),
    ...(withStyle && isRecord(row.colorGrading)
      ? { colorGrading: readFields(row.colorGrading, 'exposure contrast highlights shadows whites blacks temperature tint saturation vignette') }
      : {}),
    ...(withStyle && isRecord(row.transform) ? { transform: readTransformProjection(row.transform) } : {}),
    ...(withStyle && row.style ? { style: readFields(row.style, STYLE_FIELDS) } : {}),
    ...(withStyle && isRecord(row.liveDucking) && typeof row.liveDucking.enabled === 'boolean'
      ? { liveDucking: readFields(row.liveDucking, 'enabled amountDb attackMs releaseMs holdMs') }
      : {}),
    ...(withStyle && Array.isArray(row.words)
      ? { words: row.words.slice(0, 200).filter(isRecord).map((word) => readFields(word, 'text startSec endSec')) }
      : {}),
  }))
}

function validateAnalyze(result, command) {
  const { mode } = command.args
  if (!isRecord(result) || result.projectId !== command.projectId || result.mode !== mode) {
    throw new ClipDomainError('INVALID_RECEIPT', 'The editor did not return the requested Clip analysis.')
  }
  if (mode === 'transcript') {
    if (!Number.isFinite(result.subtitleCount) || !Number.isFinite(result.wordCount)
      || !Number.isFinite(result.sentenceCount) || !Array.isArray(result.sentences)
      || !Array.isArray(result.pauses) || !Array.isArray(result.fillers)) {
      throw new ClipDomainError('INVALID_RECEIPT', 'The editor did not return a valid transcript analysis.')
    }
    return {
      ...readFields(result, 'projectId revision revisionEpoch mode durationSec subtitleCount wordCount sentenceCount estimatedWordCount'),
      speakers: Array.isArray(result.speakers) ? result.speakers.slice(0, 100).map((speaker) => safeText(speaker, 80)).filter(Boolean) : [],
      sentences: result.sentences.slice(0, 500).filter(isRecord).map((row) => readFields(row, 'index startSec endSec text speaker wordStart wordEnd')),
      pauses: result.pauses.slice(0, 250).filter(isRecord).map((row) => readFields(row, 'startSec endSec gapSec cutFromSec cutToSec')),
      fillers: result.fillers.slice(0, 250).filter(isRecord).map((row) => readFields(row, 'startSec endSec text phrase wordStart wordEnd')),
      ...(Array.isArray(result.matches)
        ? { matches: result.matches.slice(0, 100).filter(isRecord).map((row) => readFields(row, 'startSec endSec text wordStart wordEnd')) }
        : {}),
    }
  }
  if (mode === 'beats') {
    if (!Number.isFinite(result.bpm) || !Number.isFinite(result.beatCount) || !Array.isArray(result.beats)) {
      throw new ClipDomainError('INVALID_RECEIPT', 'The editor did not return a valid beat analysis.')
    }
    return {
      ...readFields(result, 'projectId mode clipId mediaId bpm confidence audioDurationSec beatCount downbeatCount truncated'),
      beats: result.beats.slice(0, 500).filter(isRecord).map((row) => readFields(row, 'timeSec sourceTimeSec strength index isDownbeat isSubdivision')),
      downbeats: Array.isArray(result.downbeats) ? result.downbeats.slice(0, 500).filter(Number.isFinite) : [],
    }
  }
  if (!Number.isFinite(result.highlightCount) || !Array.isArray(result.highlights)) {
    throw new ClipDomainError('INVALID_RECEIPT', 'The editor did not return a valid highlight analysis.')
  }
  return {
    ...readFields(result, 'projectId mode clipId mediaId audioDurationSec highlightCount'),
    highlights: result.highlights.slice(0, 20).filter(isRecord).map((row) => readFields(row, 'startSec endSec durationSec score title reason')),
  }
}

function validateRead(result, command) {
  const { revision, revisionEpoch = 0, view } = result
  if (result.projectId !== command.projectId || view !== command.args.view || !isClipRevision(revision)
    || revisionEpoch !== (command.revisionEpoch ?? 0) || !Number.isFinite(result.durationSec) || !Number.isFinite(result.playheadSec)) {
    throw new ClipDomainError('INVALID_RECEIPT', 'The editor did not return the requested native Clip projection.')
  }
  if (command.args?.draftId !== undefined) {
    if (!isRecord(result.draft) || result.draft.draftId !== command.args.draftId
      || !isClipRevision(result.draft.baseRevision)
      || !Number.isInteger(result.draft.stagedBatchCount) || result.draft.stagedBatchCount < 0
      || !Number.isInteger(result.draft.stagedOperationCount) || result.draft.stagedOperationCount < 0
      || typeof result.draft.isNoop !== 'boolean') {
      throw new ClipDomainError('INVALID_RECEIPT', 'The editor did not return the requested shadow draft projection.')
    }
  }
  const snapshot = { ...readFields(result, 'title durationSec fps width height aspectRatio backgroundFillMode backgroundColor playheadSec isPlaying trackCount clipCount mediaCount missingMediaCount subtitleCount markerCount graphicInstanceCount'),
    view, revision, revisionEpoch, mode: command.mode, selectedClips: readItems(result.selectedClips, 'id name trackId startSec endSec').slice(0, 3) }
  if (isRecord(result.inOut) && Number.isFinite(result.inOut.inSec) && Number.isFinite(result.inOut.outSec) && result.inOut.outSec > result.inOut.inSec) {
    snapshot.inOut = { inSec: result.inOut.inSec, outSec: result.inOut.outSec }
  }
  if (Number.isFinite(result.updatedAt)) snapshot.updatedAt = result.updatedAt
  if (command.binding) Object.assign(snapshot, { workspaceId: command.binding.workspaceId, nodeId: command.binding.nodeId })
  if (command.args?.draftId !== undefined && isRecord(result.draft)) {
    snapshot.draft = {
      draftId: result.draft.draftId,
      baseRevision: result.draft.baseRevision,
      stagedBatchCount: result.draft.stagedBatchCount,
      stagedOperationCount: result.draft.stagedOperationCount,
      isNoop: result.draft.isNoop,
    }
  }
  if (view === 'summary') return snapshot
  if (view === 'tracks') return { ...snapshot, tracks: readItems(result.tracks, TRACK_FIELDS) }
  const clips = readItems(result.clips, CLIP_FIELDS, true)
  if (view === 'clips') return { ...snapshot, clips }
  const tracks = readItems(result.tracks, TRACK_FIELDS).map((track, index) => ({
    ...track, clips: readItems(result.tracks[index].clips, CLIP_FIELDS, true),
    transitions: readItems(result.tracks[index].transitions ?? [], 'id clipAId clipBId edge type durationSec'),
  }))
  const media = readItems(result.media, 'id mediaId name type missing durationSec width height').map((item, index) => {
    const source = sourceProjection(result.media[index].omnimuxSource)
    return source ? { ...item, omnimuxSource: source } : item
  })
  const graphicInstances = Array.isArray(result.graphicInstances)
    ? readItems(result.graphicInstances, 'id name templateId category trackId startSec durationSec').map((row, index) => {
        const rawValues = result.graphicInstances[index]?.values
        const values = {}
        if (isRecord(rawValues)) {
          for (const [k, v] of Object.entries(rawValues)) {
            if (!isReferenceId(k)) continue
            if (typeof v === 'string') values[k] = safeText(v, 4000) ?? ''
            else if (typeof v === 'boolean' || Number.isFinite(v)) values[k] = v
            else if (isRecord(v) && Number.isFinite(v.x) && Number.isFinite(v.y)) values[k] = { x: v.x, y: v.y }
          }
        }
        return { ...row, values }
      })
    : undefined
  return {
    ...snapshot,
    tracks,
    clips,
    media,
    ...(graphicInstances ? { graphicInstances } : {}),
    ...(Array.isArray(result.markers) ? { markers: readItems(result.markers, 'id timeSec durationSec label color comment kind') } : {}),
    subtitles: readItems(result.subtitles, 'id trackId text startSec endSec hidden animationStyle speaker language wordCount', true),
  }
}

function validateView(result, command) {
  const { action, durationSec, playheadSec, isPlaying, selectedClipIds, revision } = result
  if (result.projectId !== command.projectId || action !== command.args.action || !isClipRevision(revision)
    || !Number.isFinite(durationSec) || durationSec < 0 || !Number.isFinite(playheadSec) || playheadSec < 0
    || typeof isPlaying !== 'boolean' || !Array.isArray(selectedClipIds) || !selectedClipIds.every(isReferenceId)) {
    throw new ClipDomainError('INVALID_RECEIPT', 'The editor did not return the requested native playback state.')
  }
  return { action, durationSec, playheadSec, isPlaying, selectedClipIds, revision }
}

function validateEdit(result, command) {
  const { operations, validateOnly, draft } = command.args
  const expectedOps = Array.isArray(operations) ? operations : []
  const draftAction = draft?.action
  const expectsNoCommit = validateOnly === true
    || (Boolean(draftAction) && (draftAction !== 'commit' || result.compactedNoop === true))
  const validCommitState = expectsNoCommit
    ? result.revision === command.baseRevision && result.undoStep === false && !result.persisted
    : result.revision > command.baseRevision && result.undoStep === true
  if (result.projectId !== command.projectId || !isClipRevision(result.revision)
    || !Array.isArray(result.results) || result.results.length !== expectedOps.length
    || !result.results.every((row, index) => isRecord(row) && row.type === expectedOps[index].type)
    || typeof result.persisted !== 'boolean' || (result.synchronized === true && !result.persisted)
    || !validCommitState) {
    throw new ClipDomainError('INVALID_RECEIPT', 'The editor did not report the expected revision and batch result.')
  }
  const projected = {
    ...readFields(result, 'description durationSec revision undoStep persisted synchronized conflict actionId'),
    validateOnly: validateOnly === true,
    results: result.results.map(projectEditResult),
  }
  if (draftAction) {
    if (!isRecord(result.draft) || result.draft.action !== draftAction) {
      throw new ClipDomainError('INVALID_RECEIPT', 'The editor did not report the expected shadow draft receipt.')
    }
    const expectedStatus = validateOnly && (draftAction === 'stage' || draftAction === 'commit')
      ? 'preview'
      : draftAction === 'stage' || draftAction === 'inspect'
        ? 'open'
        : draftAction === 'discard'
          ? 'discarded'
          : (result.compactedNoop === true ? 'committed_noop' : 'committed')
    const draftIdOptional = Boolean(validateOnly && draftAction === 'stage' && !draft.draftId)
    const validDraftId = draftIdOptional
      ? (result.draft.draftId === null || isValidDraftId(result.draft.draftId))
      : isValidDraftId(result.draft.draftId) && (!draft.draftId || result.draft.draftId === draft.draftId)
    if (
      result.draft.status !== expectedStatus
      || !validDraftId
      || !isClipRevision(result.draft.baseRevision)
      || !Number.isInteger(result.draft.stagedBatchCount) || result.draft.stagedBatchCount < 0
      || !Number.isInteger(result.draft.stagedOperationCount) || result.draft.stagedOperationCount < 0
      || !isRecord(result.draft.netDiff) || typeof result.draft.netDiff.isNoop !== 'boolean'
    ) {
      throw new ClipDomainError('INVALID_RECEIPT', 'The editor returned an invalid shadow draft receipt.')
    }
    if (draftAction === 'commit') {
      if (typeof result.compactedNoop !== 'boolean' || typeof result.compactedIntoSingleUndo !== 'boolean'
        || result.compactedIntoSingleUndo === result.compactedNoop) {
        throw new ClipDomainError('INVALID_RECEIPT', 'The editor returned inconsistent commit compaction flags.')
      }
      projected.compactedNoop = result.compactedNoop
      projected.compactedIntoSingleUndo = result.compactedIntoSingleUndo
    }
    projected.draft = sanitizeDraftSummary(result.draft)
  }
  return projected
}

function exportResult(jobs, id) {
  const job = jobs.get(id)
  if (job.status === 'awaiting-upload' || (job.binding && job.status === 'file-saved')) return null
  if (!job.fileSaved) {
    throw new ClipDomainError(job.error?.code ?? 'export-upload-failed', job.error?.message ?? 'The Clip export has no verified MP4.',
      { requestId: job.requestId, exportJobId: job.exportJobId })
  }
  const { output: { durationMs, ...output }, ...result } = job
  return { ...result, output: { ...output, durationSec: durationMs / 1000 } }
}

export function createClipTools({
  store,
  broker,
  exportJobs,
  getWorkflowClip,
  getMediaResolver,
  getAssetLibrary,
  getProductsLibrary,
  recipeBatch,
  motionService,
  mediaTransfers,
  mediaNotes,
  mediaIndex,
  autoIndexer,
  mediaFfmpeg,
  getAttachments,
  getFfmpegResolver,
}) {
  const recipeStore = createDefaultRecipeStore({ getAssetLibrary })
  const notesStore = mediaNotes ?? createMediaNotesStore({ paths: store.paths })
  const indexStore = mediaIndex ?? createMediaIndexStore({ paths: store.paths })
  let fallbackRecipeBatch
  const getRecipeBatch = () => recipeBatch ?? (fallbackRecipeBatch ??= createRecipeBatchService({
    paths: store.paths,
    store,
    recipeStore,
    getProductsLibrary,
  }))
  let fallbackMotionService
  const getMotionService = () => motionService ?? (fallbackMotionService ??= createMotionClipService({
    paths: store.paths,
    getMediaResolver,
    getAssetLibrary,
    getWorkflowClip,
    getFfmpegResolver,
  }))
  const snapshotsWithAttachments = new WeakMap()
  function withAttachments(value) {
    if (!snapshotsWithAttachments.has(value)) {
      const attachments = getAttachments?.()
      if (!attachments?.saveImage) return value
      const attached = (async () => {
        const frames = []
        for (const frame of value.frames) {
          try {
            const attachment = await attachments.saveImage({ data: await readFile(frame.path), mediaType: 'image/png', name: basename(frame.path) })
            frames.push(attachment ? { ...frame, attachment } : frame)
          } catch (error) {
            console.warn('[omnimux-clip] Snapshot attachment skipped:', error?.message ?? error)
            frames.push(frame)
          }
        }
        return { ...value, frames }
      })()
      snapshotsWithAttachments.set(value, attached)
    }
    return snapshotsWithAttachments.get(value)
  }

  const sheetAttachments = new WeakMap()
  function withContactSheetAttachment(value) {
    if (!sheetAttachments.has(value)) {
      const attachments = getAttachments?.()
      if (!attachments?.saveImage || !value?.contactSheet?.path) return value
      const attached = (async () => {
        try {
          const attachment = await attachments.saveImage({
            data: await readFile(value.contactSheet.path),
            mediaType: 'image/jpeg',
            name: basename(value.contactSheet.path),
          })
          return attachment ? { ...value, attachment } : value
        } catch (error) {
          console.warn('[omnimux-clip] Contact sheet attachment skipped:', error?.message ?? error)
          return value
        }
      })()
      sheetAttachments.set(value, attached)
    }
    return sheetAttachments.get(value)
  }

  function live(operation, timeoutMs, args, exec, options = {}) {
    const session = sessionOf(exec)
    if (!session?.id && options.savedFallback && args.projectId && !args.windowInstanceId) return null
    if (!broker) throw new ClipDomainError('EDITOR_OFFLINE', 'The Clip Host cannot reach the live editor.')
    const { requestId, baseRevision, baseRevisionEpoch, projectId, windowInstanceId, ...parameters } = args
    return broker.run({ operation, sessionId: session?.id, signal: exec?.signal, selector: targetFor(args), requestId, baseRevision, baseRevisionEpoch,
      args: parameters, timeoutMs, ...options })
  }

  const headlessEdit = createHeadlessEditRunner({
    store,
    hasLiveLease: (id, sid) => Boolean(broker?.hasLiveLease?.(id, { sessionId: sid })),
    getWorkflowClip,
    getMediaResolver,
    getAssetLibrary,
    getMotionService,
    getFfmpegResolver,
    mediaTransfers,
    ...(autoIndexer ? { onMediaImported: (job) => autoIndexer.enqueue(job) } : {}),
  })

  function loadAuthorizedProject(projectId, exec) {
    const cleanId = assertProjectId(projectId)
    const loaded = store.load(cleanId)
    if (loaded.binding) {
      const sessionId = sessionOf(exec)?.id
      if (typeof sessionId !== 'string' || !sessionId || sessionId === 'default') {
        throw new ClipDomainError('SESSION_REQUIRED', 'This Clip operation requires a trusted tool conversation.')
      }
      resolveWorkflowBinding(getWorkflowClip?.(), loaded.binding, sessionId)
    }
    return loaded
  }

  function openProject(args, exec) {
    if (!broker) throw new ClipDomainError('EDITOR_OFFLINE', 'The Clip Host cannot open the live editor.')
    const selector = targetFor(args)
    const { projectId, binding } = selector
    const sessionId = sessionOf(exec)?.id
    return broker.open({ selector, requestId: args.requestId, signal: exec?.signal, sessionId, timeoutMs: 22_000,
      resolveTarget() {
        const saved = store.exists(projectId) ? store.load(projectId) : null
        if (saved?.binding && binding && !sameBinding(saved.binding, binding)) {
          throw new ClipDomainError('clip-binding-mismatch', 'The Clip project belongs to another composition node.')
        }
        const target = binding ?? saved?.binding
        if (target) {
          resolveWorkflowBinding(getWorkflowClip?.(), target, sessionId)
          return { projectId, mode: 'canvas', binding: target }
        }
        if (projectId.startsWith('clip_node_')) throw ClipDomainError.projectNotMaterialized(projectId)
        if (!saved) store.load(projectId)
        return { projectId, mode: 'standalone' }
      },
    })
  }

  async function maybeAutoOpen(args, exec) {
    if (args.autoOpen !== true) {
      if (!Object.hasOwn(args, 'autoOpen')) return args
      const { autoOpen: _ignored, ...rest } = args
      return rest
    }
    if (!args.projectId) {
      throw ClipDomainError.invalidJson('autoOpen requires projectId.')
    }
    const { autoOpen: _ignored, ...rest } = args
    const openRequestId = typeof args.requestId === 'string' && args.requestId.length <= 123
      ? `${args.requestId}:open`
      : undefined
    const opened = await openProject({
      projectId: args.projectId,
      ...(args.windowInstanceId !== undefined ? { windowInstanceId: args.windowInstanceId } : {}),
      ...(openRequestId !== undefined ? { requestId: openRequestId } : {}),
    }, exec)
    return {
      ...rest,
      projectId: opened.projectId,
      windowInstanceId: args.windowInstanceId ?? opened.windowInstanceId,
    }
  }

  function tool(name, description, timeoutMs, fields, run, output = jsonOut) {
    const validationSchema = objectParams(fields)
    return { name, description, timeoutMs, parameters: toHarnessParameters(validationSchema), output, async execute(args, exec) {
      validateValue(args, validationSchema, name)
      return run(args, exec)
    } }
  }

  return [
    tool('clip_list', 'List saved OpenReel projects, including projects migrated from older timelines. Unreadable entries are reported separately.', 10_000,
      { limit: { type: 'integer', minimum: 1, maximum: 100 } }, ({ limit }) => {
        const { projects, unavailableProjects, unavailableCount } = store.list({ limit })
        const rows = projects.map(({ durationMs, ...item }) => ({ ...item, durationSec: durationMs / 1000 }))
        return { count: rows.length, projects: rows, unavailableProjects, unavailableCount }
      }),
    tool('clip_templates', 'List built-in and validated asset-library graphic templates, editing templates, text animation presets, and built-in color look presets.', 10_000,
      {
        kind: choices('all', 'graphic', 'editing', 'text_animation', 'look'),
        category: string(64),
        templateId: string(128),
        includeAssetLibrary: boolean,
      }, (args) => listClipTemplates(args, { getAssetLibrary })),
    tool('clip_recipes', 'List, read or validate replication recipes (复刻配方) stored in the asset library. list returns summaries, get returns recipe JSON plus the etag needed to update it, validate checks recipeJson without saving.', 15_000,
      {
        action: choices('list', 'get', 'validate'),
        assetId: string(256),
        recipeJson: string(262_144),
        query: string(80),
        limit: { ...integer, minimum: 1, maximum: 100 },
      }, (args) => runRecipeRead(recipeStore, args)),
    tool('clip_recipe_save', 'Create a replication recipe in the asset library, or update one with assetId and the expectedEtag from clip_recipes get. recipeJson must match omnimux.replication-recipe/v0.1. validateOnly checks without saving. Updates keep the recipe name.', 30_000,
      {
        recipeJson: required(string(262_144)),
        assetId: string(256),
        expectedEtag: string(128),
        validateOnly: boolean,
      }, (args) => runRecipeSave(recipeStore, args)),
    tool('clip_recipe_export', 'Extract a replication recipe from a saved Clip project timeline and save or preview (dryRun) it in the asset library. Updates keep recipe.name and require expectedEtag.', 30_000,
      {
        projectId: required(projectIdArg),
        name: string(40),
        summary: string(2000),
        categories: arrayOf(string(64), 16, 1),
        platforms: arrayOf(string(64), 16, 1),
        assetId: string(256),
        expectedEtag: string(128),
        dryRun: boolean,
        validateOnly: boolean,
      }, (args) => runRecipeExportFromProject({ store, recipeStore, getKnownTemplateIds: builtinTemplateIds() }, args)),
    tool('clip_recipe_batch', 'Create, list, inspect, cancel or retry a sequential batch replication queue applying one replication recipe to up to 20 products.', 120_000,
      {
        action: choices('create', 'list', 'get', 'cancel', 'retry'),
        recipeAssetId: string(256),
        productIds: arrayOf(string(128), BATCH_MAX_PRODUCTS, 1),
        projectNamePrefix: string(40),
        batchId: string(128),
        limit: { ...integer, minimum: 1, maximum: 100 },
        wait: boolean,
      }, (args) => runRecipeBatch(getRecipeBatch(), args)),
    tool('clip_look_media', 'Generate a timestamped JPEG contact sheet (or resized image preview) to inspect unplaced or project footage before placing on the timeline, plus any cached visual note for that file.', 120_000,
      {
        ...clipMediaSelectorFields,
        fromSec: seconds,
        toSec: seconds,
        count: { type: 'integer', minimum: 1, maximum: 12 },
        columns: { type: 'integer', minimum: 1, maximum: 4 },
        tileWidth: { type: 'integer', minimum: 160, maximum: 640 },
        timestamps: boolean,
      }, async (args, exec) => {
        if (args.fromSec !== undefined && args.toSec !== undefined && args.toSec <= args.fromSec) {
          throw ClipDomainError.invalidJson('toSec must be greater than fromSec.')
        }
        const session = sessionOf(exec)
        const sessionId = session?.id
        const cwd = session?.header?.cwd
        const resolved = await resolveAuthorizedMediaFile(args, {
          store,
          paths: store.paths,
          sessionId,
          cwd,
          getMediaResolver,
          getWorkflowClip,
          getAssetLibrary,
          getMotionService,
          signal: exec?.signal,
        })
        try {
          const sheet = await generateMediaContactSheet({
            paths: store.paths,
            filePath: resolved.filePath,
            sha256: resolved.sha256,
            mimeType: resolved.mimeType,
            displayName: resolved.displayName,
            fromSec: args.fromSec,
            toSec: args.toSec,
            count: args.count,
            columns: args.columns,
            tileWidth: args.tileWidth,
            timestamps: args.timestamps !== false,
            signal: exec?.signal,
            bin: mediaFfmpeg?.bin,
            runChild: mediaFfmpeg?.runChild,
          })
          const note = await notesStore.get(resolved.sha256)
          const visualNote = compactNoteProjection(note)
          return withContactSheetAttachment({
            ...sheet,
            ...(resolved.projectId ? { projectId: resolved.projectId } : {}),
            ...(resolved.mediaId ? { mediaId: resolved.mediaId } : {}),
            ...(visualNote ? { visualNote } : {}),
          })
        } finally {
          await resolved.cleanup()
        }
      }, {
        schema: jsonOut.schema,
        render: (_args, value) => {
          const sheet = value.contactSheet ?? {}
          const head = `${value.displayName || 'media'} | ${value.mediaKind} | ${sheet.width ?? 0}x${sheet.height ?? 0} JPEG (${sheet.frameCount ?? 0} frames, ${sheet.columns ?? 1}x${sheet.rows ?? 1})`
          const framesLine = Array.isArray(value.frames) && value.frames.length
            ? value.frames.map((frame) => `#${frame.index} ${frame.timeSec}s`).join(', ')
            : ''
          const noteLine = value.visualNote?.summary ? `Visual note: ${value.visualNote.summary}` : ''
          const linkLine = sheet.path ? `[Contact sheet JPEG](<${sheet.path}>)` : ''
          const summary = [head, framesLine, noteLine, linkLine].filter(Boolean).join('\n')
          return [{ type: 'text', text: summary }, ...(value.attachment ? [{ type: 'image', attachment: value.attachment }] : [])]
        },
      }),
    tool('clip_note_media', 'Store, retrieve, list, or delete concise Agent visual notes for media keyed strictly by SHA-256 content digest.', 30_000,
      {
        action: choices('set', 'get', 'list', 'delete'),
        sha256: string(64),
        ...clipMediaSelectorFields,
        summary: string(2000),
        tags: arrayOf(string(40), 20, 0),
        shots: arrayOf(mediaShotEntry, 50, 0),
        displayName: string(160),
        query: string(160),
        tag: string(40),
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      }, async (args, exec) => {
        const hasSelector = ['projectId', 'mediaId', 'path', 'sourceUrl', 'libraryAssetId', 'fileId', 'canvasNodeId', 'outputIndex', 'projectAssetId', 'workspaceId', 'motionClipId']
          .some((key) => args[key] !== undefined)
        const action = args.action ?? (args.summary !== undefined ? 'set'
          : (args.query !== undefined || args.tag !== undefined || (args.limit !== undefined && !args.sha256 && !hasSelector)) ? 'list' : 'get')
        if (action === 'list') {
          if (args.sha256 !== undefined || hasSelector || args.summary !== undefined || args.tags !== undefined || args.shots !== undefined) {
            throw ClipDomainError.invalidJson('list action only supports query, tag, and limit.')
          }
          return notesStore.list({ query: args.query, tag: args.tag, limit: args.limit })
        }
        if (args.query !== undefined || args.tag !== undefined || args.limit !== undefined) {
          throw ClipDomainError.invalidJson('query, tag, and limit are only supported in list action.')
        }
        if (args.sha256 !== undefined && hasSelector) {
          throw ClipDomainError.invalidJson('Specify either sha256 or a media selector, not both.')
        }
        let sha256 = args.sha256 !== undefined ? assertSha256(args.sha256) : undefined
        let displayName = args.displayName
        if (!sha256) {
          const session = sessionOf(exec)
          const resolved = await resolveAuthorizedMediaDigest(args, {
            store,
            sessionId: session?.id,
            cwd: session?.header?.cwd,
            getMediaResolver,
            getWorkflowClip,
            getAssetLibrary,
            getMotionService,
            signal: exec?.signal,
          })
          sha256 = resolved.sha256
          displayName = displayName ?? resolved.displayName
        }
        if (action === 'delete') return notesStore.delete(sha256)
        if (action === 'get') {
          const note = await notesStore.get(sha256)
          return note ? { found: true, note } : { found: false, sha256 }
        }
        return {
          saved: true,
          note: await notesStore.set(sha256, {
            summary: args.summary,
            tags: args.tags,
            shots: args.shots,
            ...(displayName !== undefined ? { displayName } : {}),
          }),
        }
      }),
    tool('clip_motion_clip', 'Render, list, inspect, or delete a versioned L2 sandboxed HTML/GSAP/Three.js code-motion clip saved in clip-vault for import_media or relink_media via motionClipId.', 150_000,
      {
        action: choices('render', 'list', 'get', 'delete'),
        motionClipId: string(128),
        expectedVersion: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
        name: string(120),
        html: { type: 'string', minLength: 1, maxLength: 262_144 },
        params: { type: 'object', additionalProperties: true },
        width: { type: 'integer', minimum: 240, maximum: 1920 },
        height: { type: 'integer', minimum: 240, maximum: 1920 },
        fps: { type: 'integer', minimum: 24, maximum: 60 },
        durationSec: { type: 'number', minimum: 0.5, maximum: 15 },
        webgl: boolean,
        assets: arrayOf(objectParams({
          alias: required(string(48)),
          libraryAssetId: string(256),
          fileId: string(256),
          projectAssetId: string(256),
          workspaceId: string(131),
        }), 8),
        saveToAssets: boolean,
        validateOnly: boolean,
        limit: { ...integer, minimum: 1, maximum: 100 },
      }, (args, exec) => runMotionClipAction(getMotionService(), args, { sessionId: sessionOf(exec)?.id, signal: exec?.signal })),
    tool('clip_analyze', 'Analyze project subtitles/transcript (sentences, pauses, filler words, search matches), live editor audio (BPM beats or energetic highlights), local SHA-256 media index (scene cuts, exposure, motion, pass-1 loudness; mode: "media_index"), cross-modal project search (mode: "search"), deterministic rough-cut assembly plan (mode: "plan"), or timeline improvement diagnostics and fix ops (mode: "improve").', 90_000,
      {
        ...mediaSourceFields,
        ...targetArgs,
        mode: required(choices('transcript', 'beats', 'highlights', 'media_index', 'search', 'plan', 'improve')),
        captionTrackId: string(256),
        minPauseSec: { type: 'number', minimum: 0.05, maximum: 60 },
        keepPauseSec: { type: 'number', minimum: 0, maximum: 60 },
        fillerPhrases: arrayOf(string(64), 64, 1),
        query: string(160),
        clipId: string(256),
        mediaId: string(256),
        minBpm: { type: 'number', minimum: 30, maximum: 240 },
        maxBpm: { type: 'number', minimum: 30, maximum: 300 },
        sensitivity: { type: 'number', minimum: 0.05, maximum: 1 },
        subdivision: { type: 'integer', minimum: 1, maximum: 4 },
        snapToDownbeats: boolean,
        limit: { type: 'integer', minimum: 1, maximum: 500 },
        targetClipCount: { type: 'integer', minimum: 1, maximum: 20 },
        minClipDurationSec: { type: 'number', minimum: 1, maximum: 120 },
        maxClipDurationSec: { type: 'number', minimum: 1, maximum: 300 },
        sceneThreshold: { type: 'number', minimum: 0.05, maximum: 0.95 },
        maxSceneCuts: { type: 'integer', minimum: 1, maximum: 500 },
        force: boolean,
        style: choices(...PLAN_STYLES),
        targetDurationSec: { type: 'number', minimum: 1, maximum: 3600 },
        aspectRatio: choices('16:9', '9:16', '1:1', '4:5', '21:9'),
        beats: arrayOf(seconds, 1000, 2),
        maxClips: { ...integer, minimum: 1, maximum: 60 },
        targetLufs: { type: 'number', minimum: -36, maximum: -5 },
        maxStaticShotSec: { type: 'number', minimum: 2, maximum: 60 },
        focus: arrayOf(choices(...IMPROVE_FOCUS_AREAS), 6, 1),
      }, async (args, exec) => {
        const mediaIndexOnlyKeys = ['path', 'sourceUrl', 'libraryAssetId', 'fileId', 'canvasNodeId', 'outputIndex', 'projectAssetId', 'workspaceId', 'motionClipId', 'sceneThreshold', 'maxSceneCuts', 'force']
        const singleMediaIndexKeys = ['mediaId', 'path', 'sourceUrl', 'libraryAssetId', 'fileId', 'canvasNodeId', 'outputIndex', 'projectAssetId', 'workspaceId', 'motionClipId']
        const plannerOnlyKeys = ['style', 'targetDurationSec', 'aspectRatio', 'beats', 'maxClips', 'targetLufs', 'maxStaticShotSec', 'focus']

        if (args.mode === 'media_index') {
          for (const key of ['captionTrackId', 'minPauseSec', 'keepPauseSec', 'fillerPhrases', 'query', 'clipId', 'minBpm', 'maxBpm', 'sensitivity', 'subdivision', 'snapToDownbeats', 'targetClipCount', 'minClipDurationSec', 'maxClipDurationSec', 'windowInstanceId', 'nodeId', ...plannerOnlyKeys]) {
            if (args[key] !== undefined) throw ClipDomainError.invalidJson(`${key} is not supported in media_index analysis mode.`)
          }
          validateMediaIndexOptions({
            sceneThreshold: args.sceneThreshold,
            maxSceneCuts: args.maxSceneCuts,
            force: args.force,
          })
          const session = sessionOf(exec)
          const hasSingleSelector = singleMediaIndexKeys.some((key) => args[key] !== undefined)
          if (!hasSingleSelector && args.projectId !== undefined) {
            if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 25)) {
              throw ClipDomainError.invalidJson('limit must be an integer between 1 and 25 in project media_index mode.')
            }
            const loaded = loadAuthorizedProject(args.projectId, exec)
            const indexed = await indexProjectMedia({
              project: loaded.project,
              paths: store.paths,
              indexStore,
              sceneThreshold: args.sceneThreshold,
              maxSceneCuts: args.maxSceneCuts,
              force: args.force,
              ...(args.limit !== undefined ? { limit: args.limit } : {}),
              signal: exec?.signal,
              bin: mediaFfmpeg?.bin,
              runChild: mediaFfmpeg?.runChild,
              resolveMedia: (media) => resolveAuthorizedMediaFile(
                { projectId: loaded.projectId, mediaId: media.id },
                {
                  store,
                  paths: store.paths,
                  sessionId: session?.id,
                  cwd: session?.header?.cwd,
                  getMediaResolver,
                  getWorkflowClip,
                  getAssetLibrary,
                  getMotionService,
                  signal: exec?.signal,
                },
              ),
            })
            return {
              mode: 'media_index',
              scope: 'project',
              ...indexed,
            }
          }
          if (args.limit !== undefined) {
            throw ClipDomainError.invalidJson('limit is only supported when indexing a whole project in media_index mode.')
          }
          const resolved = await resolveAuthorizedMediaFile(args, {
            store,
            paths: store.paths,
            sessionId: session?.id,
            cwd: session?.header?.cwd,
            getMediaResolver,
            getWorkflowClip,
            getAssetLibrary,
            getMotionService,
            signal: exec?.signal,
          })
          try {
            const indexed = await indexMediaFile({
              paths: store.paths,
              indexStore,
              filePath: resolved.filePath,
              sha256: resolved.sha256,
              mimeType: resolved.mimeType,
              displayName: resolved.displayName,
              sceneThreshold: args.sceneThreshold,
              maxSceneCuts: args.maxSceneCuts,
              force: args.force,
              signal: exec?.signal,
              bin: mediaFfmpeg?.bin,
              runChild: mediaFfmpeg?.runChild,
            })
            const note = await notesStore.get(resolved.sha256)
            const visualNote = compactNoteProjection(note)
            return {
              mode: 'media_index',
              ...indexed,
              ...(resolved.projectId ? { projectId: resolved.projectId } : {}),
              ...(resolved.mediaId ? { mediaId: resolved.mediaId } : {}),
              ...(visualNote ? { visualNote } : {}),
            }
          } finally {
            await resolved.cleanup()
          }
        }
        for (const key of mediaIndexOnlyKeys) {
          if (args[key] !== undefined) throw ClipDomainError.invalidJson(`${key} is only supported in media_index analysis mode.`)
        }
        if (args.mode === 'plan') {
          for (const key of ['captionTrackId', 'minPauseSec', 'keepPauseSec', 'fillerPhrases', 'query', 'clipId', 'mediaId', 'minBpm', 'maxBpm', 'sensitivity', 'subdivision', 'snapToDownbeats', 'limit', 'targetClipCount', 'minClipDurationSec', 'maxClipDurationSec', 'windowInstanceId', 'nodeId', 'maxStaticShotSec', 'focus']) {
            if (args[key] !== undefined) throw ClipDomainError.invalidJson(`${key} is not supported in plan analysis mode.`)
          }
          if (!args.projectId) throw ClipDomainError.invalidJson('projectId is required in plan analysis mode.')
          const loaded = loadAuthorizedProject(args.projectId, exec)
          return buildRoughCutPlan({
            project: loaded.project,
            style: args.style,
            targetDurationSec: args.targetDurationSec,
            aspectRatio: args.aspectRatio,
            beats: args.beats,
            maxClips: args.maxClips,
            targetLufs: args.targetLufs,
            notesStore,
            indexStore,
          })
        }
        if (args.mode === 'improve') {
          for (const key of ['captionTrackId', 'fillerPhrases', 'query', 'clipId', 'mediaId', 'minBpm', 'maxBpm', 'sensitivity', 'subdivision', 'snapToDownbeats', 'limit', 'targetClipCount', 'minClipDurationSec', 'maxClipDurationSec', 'windowInstanceId', 'nodeId', 'style', 'targetDurationSec', 'aspectRatio', 'beats', 'maxClips']) {
            if (args[key] !== undefined) throw ClipDomainError.invalidJson(`${key} is not supported in improve analysis mode.`)
          }
          if (!args.projectId) throw ClipDomainError.invalidJson('projectId is required in improve analysis mode.')
          const loaded = loadAuthorizedProject(args.projectId, exec)
          return buildTimelineImprovements({
            project: loaded.project,
            revision: loaded.revision,
            targetLufs: args.targetLufs,
            maxStaticShotSec: args.maxStaticShotSec,
            minPauseSec: args.minPauseSec,
            keepPauseSec: args.keepPauseSec,
            focus: args.focus,
            notesStore,
            indexStore,
          })
        }
        for (const key of plannerOnlyKeys) {
          if (args[key] !== undefined) throw ClipDomainError.invalidJson(`${key} is only supported in plan/improve analysis modes.`)
        }
        if (args.mode === 'search') {
          for (const key of ['captionTrackId', 'minPauseSec', 'keepPauseSec', 'fillerPhrases', 'clipId', 'mediaId', 'minBpm', 'maxBpm', 'sensitivity', 'subdivision', 'snapToDownbeats', 'targetClipCount', 'minClipDurationSec', 'maxClipDurationSec', 'windowInstanceId', 'nodeId']) {
            if (args[key] !== undefined) throw ClipDomainError.invalidJson(`${key} is not supported in search analysis mode.`)
          }
          if (!args.projectId) throw ClipDomainError.invalidJson('projectId is required in search analysis mode.')
          if (args.query === undefined || !String(args.query).trim()) {
            throw ClipDomainError.invalidJson('query is required in search analysis mode.')
          }
          if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 100)) {
            throw ClipDomainError.invalidJson('limit must be an integer between 1 and 100 in search mode.')
          }
          const loaded = loadAuthorizedProject(args.projectId, exec)
          return {
            mode: 'search',
            ...await searchProjectMedia({
              project: loaded.project,
              query: args.query,
              limit: args.limit,
              notesStore,
              indexStore,
            }),
          }
        }
        if (args.mode === 'transcript') {
          for (const key of ['clipId', 'mediaId', 'minBpm', 'maxBpm', 'sensitivity', 'subdivision', 'snapToDownbeats', 'limit', 'targetClipCount', 'minClipDurationSec', 'maxClipDurationSec']) {
            if (args[key] !== undefined) throw ClipDomainError.invalidJson(`${key} is not supported in transcript analysis mode.`)
          }
          targetFor(args)
          const result = await live('clip_analyze', 15_000, args, exec, { savedFallback: true, validateResult: validateAnalyze })
          if (result !== null) return result
          const loaded = store.load(assertProjectId(args.projectId))
          return {
            projectId: loaded.projectId,
            revision: loaded.revision,
            revisionEpoch: 0,
            mode: 'transcript',
            durationSec: loaded.project.timeline.duration,
            ...analyzeProjectTranscript(loaded.project, args),
          }
        }
        for (const key of ['minPauseSec', 'keepPauseSec', 'fillerPhrases', 'query']) {
          if (args[key] !== undefined) throw ClipDomainError.invalidJson(`${key} is only supported in transcript analysis mode.`)
        }
        if (args.mode === 'beats') {
          for (const key of ['captionTrackId', 'targetClipCount', 'minClipDurationSec', 'maxClipDurationSec']) {
            if (args[key] !== undefined) throw ClipDomainError.invalidJson(`${key} is not supported in beats analysis mode.`)
          }
          if (args.minBpm !== undefined && args.maxBpm !== undefined && args.maxBpm < args.minBpm) {
            throw ClipDomainError.invalidJson('maxBpm must be at least minBpm.')
          }
          if (args.subdivision !== undefined && args.subdivision !== 1 && args.subdivision !== 2 && args.subdivision !== 4) {
            throw ClipDomainError.invalidJson('subdivision must be 1, 2, or 4.')
          }
        } else {
          for (const key of ['minBpm', 'maxBpm', 'sensitivity', 'subdivision', 'snapToDownbeats', 'limit']) {
            if (args[key] !== undefined) throw ClipDomainError.invalidJson(`${key} is not supported in highlights analysis mode.`)
          }
          if (args.minClipDurationSec !== undefined && args.maxClipDurationSec !== undefined && args.maxClipDurationSec < args.minClipDurationSec) {
            throw ClipDomainError.invalidJson('maxClipDurationSec must be at least minClipDurationSec.')
          }
        }
        return live('clip_analyze', 55_000, args, exec, { savedFallback: false, validateResult: validateAnalyze })
      }),
    tool('clip_create', 'Create a saved, empty standalone OpenReel project. Use clip_open to show it when the user asks.', 15_000,
      { name: required(string(80)), resolution: choices('landscape', 'portrait', 'square'), fps: positive }, ({ name, resolution = 'landscape', fps = 30 }) => {
        name = name.trim()
        if (!name) throw ClipDomainError.invalidJson('name is required.')
        const projectId = `clip_${randomUUID()}`
        const [width, height, aspectRatio] = DIMENSIONS[resolution]
        const project = createNativeProject(projectId, name)
        project.settings = { ...project.settings, width, height, frameRate: fps }
        project.timeline.tracks = ['video', 'audio', 'text'].map((type) => ({ id: randomUUID(), name: type, type, clips: [], transitions: [] }))
        const { revision } = store.create(projectId, project)
        return { projectId, name, mode: 'standalone', aspectRatio, fps, revision, durationSec: 0 }
      }),
    tool('clip_open', 'Open a specific Clip project in its native standalone tab or canvas node. Use only when the user requests opening it.', 25_000,
      { ...targetArgs, ...bindingArgs, projectId: required(projectIdArg) }, (args, exec) => openProject(args, exec)),
    tool('clip_get', 'Read a native Clip snapshot with revision and revisionEpoch. Prefers the visible editor, or reads a saved project by ID (or an open shadow draft via draftId). A live read also returns windowInstanceId. Views: summary, tracks, clips, full. Times are seconds.', 15_000,
      { ...targetArgs, ...viewArgs }, async (args, exec) => {
        if (args.fromSec !== undefined && args.toSec !== undefined && args.toSec < args.fromSec) {
          throw ClipDomainError.invalidJson('toSec must be at least fromSec.')
        }
        if (args.draftId !== undefined && !isValidDraftId(args.draftId)) {
          throw ClipDomainError.invalidJson('draftId must be a valid draft identifier.')
        }
        targetFor(args)
        const liveResult = await live('clip_get', 10_000, { ...args, view: args.view ?? 'summary' }, exec, { savedFallback: true, validateResult: validateRead })
        const envelope = liveResult ? null : store.load(assertProjectId(args.projectId))
        let snapshot
        let mediaSourceItems = envelope?.project?.mediaLibrary?.items
        if (liveResult) {
          snapshot = liveResult
        } else if (args.draftId !== undefined) {
          const sessionId = sessionOf(exec)?.id
          const draftView = headlessEdit.getShadowDraft(envelope.projectId, args.draftId, {
            sessionId,
            expectedRevision: envelope.revision,
            envelope,
          })
          mediaSourceItems = draftView.project?.mediaLibrary?.items
          snapshot = {
            ...JSON.parse(JSON.stringify(nativeProjectView({ ...envelope, project: draftView.project }, args))),
            draft: draftView.draft,
          }
        } else {
          snapshot = JSON.parse(JSON.stringify(nativeProjectView(envelope, args)))
        }
        if (snapshot?.view === 'full' && Array.isArray(snapshot.media) && snapshot.media.length > 0) {
          return {
            ...snapshot,
            media: await notesStore.enrichMediaList(snapshot.media, mediaSourceItems),
          }
        }
        return snapshot
      }, {
        ...jsonOut,
        schema: {
          ...jsonOut.schema,
          properties: {
            revision: { type: 'integer' },
            revisionEpoch: { type: 'integer' },
            windowInstanceId: { type: 'string' },
          },
          required: ['revision', 'revisionEpoch'],
        },
      }),
    tool('clip_edit', 'Apply an atomic OpenReel edit batch or manage a multi-turn shadow draft transaction (draft: { action: stage | inspect | commit | discard, draftId? }). Routes through the visible editor when it holds an active lease; executes headlessly on saved projectId when no live editor holds a lease or retained canvas. All times are seconds. validateOnly checks a batch without saving. Set confirmDestructive only with explicit user intent to delete a populated track or clear the timeline.', 180_000,
      { ...targetArgs, ...revisionArgs, description: required(string(300)), operations: arrayOf(editUnion, 100, 0),
        draft: draftArgs, validateOnly: boolean, confirmDestructive: boolean }, (args, exec) => {
        if (!args.description.trim()) throw ClipDomainError.invalidJson('description is required.')
        const draftOption = validateDraftOption(args.draft, {
          operations: args.operations,
          validateOnly: args.validateOnly === true,
        })
        const normalized = {
          ...args,
          description: args.description.trim(),
          validateOnly: args.validateOnly === true,
          confirmDestructive: args.confirmDestructive === true,
          ...(draftOption ? { draft: draftOption } : {}),
        }
        const session = sessionOf(exec)
        const cwd = session?.header?.cwd
        const canUseHeadless = Boolean(normalized.projectId && !normalized.windowInstanceId)
          && !(broker?.hasLiveLease?.(normalized.projectId, { sessionId: session?.id }))
          && store.exists(assertProjectId(normalized.projectId))
        if (canUseHeadless) {
          return headlessEdit.runHeadlessEdit(normalized, {
            sessionId: session?.id,
            cwd,
            signal: exec?.signal,
          })
        }
        return live('clip_edit', 175_000, normalized, exec, {
          checkRevision: true, validateResult: validateEdit,
          prepareArgs: (input, command, sessionId) => authorizeClipEditOperations(input, {
            command,
            sessionId,
            cwd,
            getMediaResolver,
            getWorkflowClip,
            getAssetLibrary,
            getMotionService,
            mediaTransfers,
            signal: exec?.signal,
          }),
        })
      }),
    tool('clip_view', 'Control playback and selection in the visible editor. seek uses toSec and select_clips uses clipIds.', 12_000,
      { ...targetArgs, action: required(choices('seek', 'play', 'pause', 'select_clips')), toSec: seconds, fromSec: seconds,
        clipIds: arrayOf(string(256), 100) }, (args, exec) => {
        if (args.action === 'seek' && args.toSec === undefined) throw ClipDomainError.invalidJson('seek requires toSec.')
        if (args.action === 'select_clips' && !Array.isArray(args.clipIds)) throw ClipDomainError.invalidJson('select_clips requires clipIds.')
        return live('clip_view', 10_000, args, exec, { validateResult: validateView })
      }),
    tool('clip_snapshot', 'Capture up to six real PNG frames from the visible OpenReel preview at the specified times or across a range in seconds. Pass autoOpen=true with projectId to open an unopened project first (defaults to false).', 60_000,
      { ...targetArgs, times: arrayOf(seconds, MAX_SNAPSHOT_FRAMES, 1), fromSec: seconds, toSec: seconds,
        count: { ...integer, minimum: 1, maximum: MAX_SNAPSHOT_FRAMES },
        autoOpen: { ...boolean, description: 'When true and projectId is provided, open the project in the visible editor if it is not yet open before capturing frames. Defaults to false.' } }, async (args, exec) => {
        const wantsRange = args.fromSec !== undefined || args.toSec !== undefined || args.count !== undefined
        if (wantsRange && (args.times || args.fromSec === undefined || args.toSec === undefined || args.toSec <= args.fromSec)) {
          throw ClipDomainError.invalidJson('Specify times or a valid fromSec/toSec range.')
        }
        const { autoOpen, ...rest } = args
        if (autoOpen !== true) {
          return withAttachments(await live('clip_snapshot', 55_000, rest, exec, {
            validateResult: (result, command) => persistSnapshot(store.paths, result, command),
          }))
        }
        const resolvedArgs = await maybeAutoOpen(args, exec)
        return withAttachments(await live('clip_snapshot', 55_000, resolvedArgs, exec, {
          validateResult: (result, command) => persistSnapshot(store.paths, result, command),
        }))
      }, {
        schema: jsonOut.schema,
        render: (_args, value) => [{ type: 'text', text: value.frames.map((frame) =>
          `[${frame.timeSec}s · ${frame.width}×${frame.height} PNG](<${frame.path}>)`).join('\n') }, ...value.frames.flatMap(({ attachment }) =>
          attachment ? [{ type: 'image', attachment }] : [])],
      }),
    tool('clip_diagnostics', 'Diagnose a saved Clip project for black-frame gaps, clip overlaps, missing media (with structured Host recovery reasons) and invalid source bounds. Times are seconds.', 10_000,
      { projectId: required(projectIdArg) }, async ({ projectId }, exec) => {
        const envelope = store.load(assertProjectId(projectId))
        const base = diagnoseNativeProject(envelope)
        const resolver = getMediaResolver?.()
        if (!resolver || typeof resolver.stat !== 'function') return base
        const sessionId = sessionOf(exec)?.id
        if (envelope.binding && !sessionId) return base
        const reconciled = await reconcileProjectMedia(
          { store, getMediaResolver, getWorkflowClip },
          { projectId: envelope.projectId, mode: 'inspect', binding: envelope.binding, sessionId, signal: exec?.signal },
        )
        return enrichDiagnosticsWithReconcile(base, reconciled)
      }),
    tool('clip_export', 'Render and save an MP4 for the visible Clip project. Set confirm only when the user explicitly asks for an export. Optional aspectShape (original, 9:16, 1:1, 4:5) and reframe focal point ({ x, y } in 0..1) apply non-destructive Host FFmpeg focal crop/scale without altering the project timeline. Optional rangeOnly (uses explicit fromSec/toSec or saved sequence In/Out range) exports a sub-range. Optional loudnessTargetLufs (-36 to -5 LUFS, e.g. -14) and truePeakLimitDbtp (-9 to 0, default -1.5) apply two-pass FFmpeg EBU R128 loudness normalization on the Host after encode. Pass autoOpen=true with projectId to open the project before exporting (defaults to false). Returns the saved file and actual canvas commit status.', 300_000,
      {
        ...targetArgs,
        ...revisionArgs,
        confirm: required(boolean),
        resolution: choices('720p', '1080p', '4k'),
        fps: positive,
        aspectShape: { ...choices(...ASPECT_SHAPES), description: 'Optional non-destructive export crop/scale target aspect (original, 9:16, 1:1, or 4:5).' },
        reframe: objectParams({
          x: { type: 'number', minimum: 0, maximum: 1, description: 'Normalized horizontal focal point in [0, 1] (default 0.5).' },
          y: { type: 'number', minimum: 0, maximum: 1, description: 'Normalized vertical focal point in [0, 1] (default 0.5).' },
        }),
        rangeOnly: { ...boolean, description: 'Export only the explicit fromSec/toSec interval or the saved sequence In/Out work range.' },
        fromSec: { ...seconds, description: 'Optional export range start in timeline seconds.' },
        toSec: { ...positive, description: 'Optional export range end in timeline seconds.' },
        loudnessTargetLufs: { type: 'number', minimum: -36, maximum: -5, description: 'Optional target integrated loudness in LUFS (-36 to -5, e.g. -14). Enables Host two-pass FFmpeg loudnorm after encode.' },
        truePeakLimitDbtp: { type: 'number', minimum: -9, maximum: 0, description: 'Optional true-peak ceiling in dBTP (-9 to 0; defaults to -1.5 when loudnessTargetLufs is set).' },
        autoOpen: { ...boolean, description: 'When true and projectId is provided, open the project in the visible editor before starting the export. Defaults to false.' },
      }, async (args, exec) => {
        if (args.confirm !== true) throw new ClipDomainError('CONFIRMATION_REQUIRED', 'Clip export requires an explicit request from the user.')
        if (!exportJobs) throw ClipDomainError.exportEncodeFailed('The Clip export service is unavailable.')
        const loudness = validateLoudnessOptions({
          loudnessTargetLufs: args.loudnessTargetLufs,
          truePeakLimitDbtp: args.truePeakLimitDbtp,
        })
        const reframe = validateExportReframeOptions({
          aspectShape: args.aspectShape,
          reframe: args.reframe,
        })
        validateExportRangeRequest({
          rangeOnly: args.rangeOnly,
          fromSec: args.fromSec,
          toSec: args.toSec,
        })
        if (reframe || loudness) {
          const usable = mediaFfmpeg?.bin ?? await resolveFfmpegBinAsync({
            signal: exec?.signal,
            runChild: mediaFfmpeg?.runChild,
            ffmpegResolver: mediaFfmpeg?.ffmpegResolver ?? getFfmpegResolver?.(),
          })
          if (!usable || usable.missing) {
            throw new ClipDomainError('export-ffmpeg-missing', 'FFmpeg and FFprobe are required for export reframing and loudness normalization.')
          }
        }
        const {
          autoOpen,
          loudnessTargetLufs: _lufs,
          truePeakLimitDbtp: _peak,
          aspectShape: _shape,
          reframe: _reframe,
          ...rest
        } = args
        const runLiveExport = (target) => live('clip_export', 295_000, target, exec, { checkRevision: true,
          prepare: ({ requestId, projectId, baseRevision, binding, revisionEpoch, editorInstanceId, draftWriterId }) =>
            exportJobs.begin({
              requestId,
              projectId,
              projectRevision: baseRevision,
              binding,
              revisionEpoch,
              editorInstanceId,
              draftWriterId,
              ...(loudness ? { loudnessTargetLufs: loudness.targetLufs, truePeakLimitDbtp: loudness.truePeakLimitDbtp } : {}),
              ...(reframe ? { aspectShape: reframe.aspectShape, reframe: { x: reframe.x, y: reframe.y } } : {}),
              ...(args.rangeOnly !== undefined ? { rangeOnly: args.rangeOnly } : {}),
              ...(args.fromSec !== undefined ? { fromSec: args.fromSec } : {}),
              ...(args.toSec !== undefined ? { toSec: args.toSec } : {}),
            }),
          observe: ({ exportJobId }) => exportResult(exportJobs, exportJobId),
        })
        if (autoOpen !== true) return runLiveExport(rest)
        return maybeAutoOpen({ ...rest, autoOpen: true }, exec).then(runLiveExport)
      }),
  ]
}

export function registerClipTools(ctx, tools) {
  if (!ctx.tools || typeof ctx.tools.register !== 'function') return
  const register = () => {
    const disposers = tools.map((tool) => ctx.tools.register({
      ...tool,
      async execute(args, exec) {
        try {
          return await tool.execute(args, exec)
        } catch (error) {
          if (!(error instanceof ClipDomainError)) throw error
          // Harness renders the message of ordinary Errors. Retain typed details for direct consumers too.
          const { code, message, details } = clipErrorValue(error)
          const detailText = details ? ` ${JSON.stringify(details)}` : ''
          throw new ClipDomainError(code, `[${code}] ${safeClipLabel(message, 'The Clip operation failed.')}${detailText}`, details)
        }
      },
    }))
    return () => { for (const dispose of disposers) if (typeof dispose === 'function') dispose() }
  }
  if (typeof ctx.effect === 'function') ctx.effect(register, 'omnimux-clip: tools')
  else register()
}

export const CLIP_PROMPT = `Use OmniMux Clip tools to read or operate the right-side OpenReel editor. Before editing, read the target with live or saved clip_get and reuse its revision and revisionEpoch as baseRevision and baseRevisionEpoch for the same project and window. When <ui_context> includes mentionedClipEntities or frozen: true (playheadSec, inOut, selectedClips), treat those resolved IDs and timecodes as the user's primary target instead of guessing. All tool times are seconds.
Use clip_look_media to inspect unplaced or project video/image assets via timestamped JPEG contact sheets before editing, and clip_note_media to cache concise SHA-256 visual notes (auto-surfaced in clip_get and invalidated if bytes change). Use clip_get or clip_diagnostics to read saved projects and diagnose offline/drifted media reasons. Use clip_templates to discover built-in or asset-library graphic templates, editing templates, text animation presets, and color look presets (kind: "look") before applying them. Use clip_recipes to list, read or validate saved replication recipes, clip_recipe_save to create or update one, clip_recipe_export to reverse-extract a recipe from a saved project timeline, and clip_recipe_batch to replicate one recipe across multiple products sequentially (see skills/clip-recreate/SKILL.md). Use clip_analyze to inspect subtitles/pauses/filler words (mode: "transcript", supports live or saved projects), run local BPM beat and highlight analysis on open editor audio (mode: "beats" | "highlights"), build cached SHA-256 scene/signal/loudness indexes for a single asset or an entire project (mode: "media_index", with visualTags + bilingual search via mode: "search"), synthesize a deterministic zero-LLM rough-cut assembly batch (mode: "plan", returning ready clip_edit operations), or self-audit an existing timeline into an ordered non-destructive fix plan (mode: "improve"). When AMBIGUOUS_TARGET lists multiple projects or windows, resolve the target from the user's instruction or ask which one they mean. Use clip_open when asked to open a specific editor, or pass autoOpen=true with projectId on clip_snapshot/clip_export when the target project is not yet open.
Use clip_edit for the requested changes (including import_media, relink_media, set_speed_ramp, set_transform, set_grade, freeze_frame, reverse_clip, detach_audio, duplicate_clip, add_solid, set_sequence, set_in_out, set_track_state with solo/gainDb, set_volume with fadeInSec/fadeOutSec/voiceIsolation, add_graphic_instance/update_graphic_params/remove_graphic_instance, apply_editing_template, set_keyframes, set_text_animation, import_subtitles, set_caption_style, cut_transcript_ranges, set_marker, remove_marker, set_audio_ducking, and sync_clips_to_beats), optionally with validateOnly first, or pass draft: { action: "stage" | "inspect" | "commit" | "discard", draftId? } to stage multi-turn edits off-store (readable via clip_get({ draftId })) and compact all net non-noop changes into a single undo entry on commit (no-op commits skip saving and undo history). When a saved projectId has no active live editor lease or retained canvas, clip_edit executes deterministically headlessly against the saved Host project (note sync_clips_to_beats requires explicit beats[] when headless); when a live editor holds the project, it routes exclusively to the live editor. Set confirmDestructive only with explicit user intent to delete a populated track or clear the timeline. Use clip_motion_clip for sandboxed code-driven shots (charts/UI/3D), then import_media or relink_media(allowVersionUpdate=true) via motionClipId (see skills/clip-motion-code/SKILL.md). Use clip_export only on an explicit export request, with confirm=true (optionally passing aspectShape such as 9:16/1:1/4:5 with reframe { x, y }, rangeOnly/fromSec/toSec, and loudnessTargetLufs such as -14 with truePeakLimitDbtp such as -1.5).
On REVISION_CONFLICT, read the current revision and reconsider the edit. For outcome-unknown, recheck the same request ID. Follow skills/clip-craft/SKILL.md for editing decisions and skills/clip-recreate/SKILL.md for reference recreation workflows.`
