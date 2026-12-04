import { ClipDomainError } from '../errors.js'
import { calculateProjectDuration } from '../client/openreel/core/timeline/project-duration'
import { reconcileGraphicInstances } from '../client/openreel/core/graphic-templates/instances'
import { reconcileMulticamAudio } from '../client/openreel/core/multicam/fixed-audio'
import type { MediaItem, Project } from '../client/openreel/core/types/project'
import { sourceProjection } from '../timeline/nativeProjectFields.js'
import { assertSafeFields, boolean, fields, invalid, referenceId, text, type Fields } from '../client/live/native-input'
import { addSolid, editText, setClipEffect, setGrade, setKeyframes, setTextAnimation, setTransform } from '../client/live/native-overlays'
import {
  cutTranscriptRanges,
  importSubtitles,
  removeMarker,
  setAudioDucking,
  setCaptionStyle,
  setMarker,
  syncClipsToBeats,
} from '../client/live/native-rhythm'
import {
  addGraphicInstance,
  applyEditingTemplateToDraft,
  removeGraphicInstance,
  updateGraphicParams,
} from '../client/live/native-templates'
import {
  NativeDraft,
  addMediaClip,
  addTrack,
  addTransition,
  cutSilences,
  detachAudio,
  duplicateClip,
  freezeFrame,
  moveClip,
  removeClip,
  removeRange,
  removeTrack,
  removeTransition,
  requireClearConfirmation,
  reverseClip,
  setInOut,
  setSequence,
  setSpeed,
  setSpeedRamp,
  setTrackState,
  setVolume,
  splitClip,
  trimClip,
} from '../client/live/native-timeline'

export interface HeadlessEditCallbacks {
  stageHeadlessMedia: (project: Project, operation: Fields) => Promise<{ item: MediaItem; reused: boolean }>
  relinkHeadlessMedia: (project: Project, operation: Fields) => Promise<{ project: Project; result: Fields }>
  skipClearConfirmation?: boolean
}

const edits = {
  add_track: addTrack,
  remove_track: removeTrack,
  set_track_state: setTrackState,
  trim_clip: trimClip,
  split_clip: splitClip,
  move_clip: moveClip,
  remove_clip: removeClip,
  remove_range: removeRange,
  cut_silences: cutSilences,
  set_volume: setVolume,
  set_speed: setSpeed,
  set_speed_ramp: setSpeedRamp,
  set_grade: setGrade,
  freeze_frame: freezeFrame,
  reverse_clip: reverseClip,
  detach_audio: detachAudio,
  duplicate_clip: duplicateClip,
  add_solid: addSolid,
  set_sequence: setSequence,
  set_in_out: setInOut,
  add_text: editText,
  set_text: editText,
  set_subtitle_style: editText,
  add_transition: addTransition,
  remove_transition: removeTransition,
  set_clip_effect: setClipEffect,
  set_transform: setTransform,
  add_graphic_instance: addGraphicInstance,
  update_graphic_params: updateGraphicParams,
  remove_graphic_instance: removeGraphicInstance,
  apply_editing_template: applyEditingTemplateToDraft,
  set_keyframes: setKeyframes,
  set_text_animation: setTextAnimation,
  import_subtitles: importSubtitles,
  set_caption_style: setCaptionStyle,
  cut_transcript_ranges: cutTranscriptRanges,
  set_marker: setMarker,
  remove_marker: removeMarker,
  set_audio_ducking: setAudioDucking,
  sync_clips_to_beats: syncClipsToBeats,
}

function operationError(error: unknown, operationIndex: number) {
  const failure = error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? new ClipDomainError(error.code, error.message, { ...('details' in error ? error.details as object : undefined), operationIndex })
    : new ClipDomainError('invalid-json', error instanceof Error ? error.message : 'OpenReel could not plan the edit', { operationIndex })
  return Object.assign(failure, { operationIndex })
}

async function planHeadlessMedia(draft: NativeDraft, op: Fields, callbacks: HeadlessEditCallbacks) {
  if (op.type === 'add_clip' && op.mediaType === 'text') return editText(draft, op)
  if (op.type === 'add_clip' && op.mediaId !== undefined) {
    const id = referenceId(op.mediaId, 'mediaId')
    const item = draft.project.mediaLibrary.items.find((entry) => entry.id === id)
    if (!item) throw ClipDomainError.mediaMissing('The mediaId is not in this project')
    return addMediaClip(draft, op, item)
  }
  const requestedMediaId = op.mediaId === undefined ? undefined : referenceId(op.mediaId, 'mediaId')
  const { item, reused } = await callbacks.stageHeadlessMedia(
    draft.project,
    requestedMediaId !== undefined ? { ...op, mediaId: requestedMediaId } : op,
  )
  if (!reused) {
    const { mediaLibrary } = draft.project
    const restored = mediaLibrary.items.some((existing) => existing.id === item.id)
    const items = restored
      ? mediaLibrary.items.map((existing) => (existing.id === item.id ? item : existing))
      : [...mediaLibrary.items, item]
    draft.replace({ ...draft.project, mediaLibrary: { ...mediaLibrary, items } })
  }
  const place = op.type === 'add_clip' || boolean(op.placeOnTimeline, 'placeOnTimeline') !== false
  const placement = place ? await addMediaClip(draft, op, item, op.type === 'import_media') : undefined
  const projectedSource = sourceProjection(item.omnimuxSource)
  return {
    mediaId: item.id,
    reused,
    ...(projectedSource ? { omnimuxSource: projectedSource } : {}),
    ...(item.omnimuxSource?.handle?.scope ? { scope: item.omnimuxSource.handle.scope } : {}),
    ...placement,
  }
}

async function planHeadlessRelink(draft: NativeDraft, op: Fields, callbacks: HeadlessEditCallbacks) {
  const { project, result } = await callbacks.relinkHeadlessMedia(draft.project, op)
  draft.replace(project)
  return result
}

/**
 * Execute an atomic `clip_edit` batch directly against a detached clone of the
 * canonical OpenReel project using OpenReel's own core `ActionExecutor` and
 * native timeline operations.
 */
export async function executeHeadlessNativeEdit(
  project: Project,
  args: unknown,
  callbacks: HeadlessEditCallbacks,
) {
  const request = fields(args, 'clip_edit arguments')
  const description = text(request.description, 'description', 300).trim()
  if (!description) invalid('description is required')
  const validateOnly = boolean(request.validateOnly, 'validateOnly') === true
  const confirmDestructive = boolean(request.confirmDestructive, 'confirmDestructive') === true
  if (!Array.isArray(request.operations) || !request.operations.length) {
    invalid('operations must be a non-empty array')
  }
  const operations = request.operations.map((operation, index) => {
    try {
      const op = fields(operation, `operations[${index}]`)
      if (op.projectId !== undefined) invalid('Target the project on the command, not an individual operation')
      if (
        typeof op.type !== 'string'
        || (!Object.hasOwn(edits, op.type) && op.type !== 'add_clip' && op.type !== 'import_media' && op.type !== 'relink_media')
      ) {
        invalid(`operations[${index}].type is unsupported`)
      }
      assertSafeFields(op)
      return op
    } catch (error) {
      throw operationError(error, index)
    }
  })

  const initial = structuredClone(project)
  const draft = new NativeDraft(structuredClone(initial), confirmDestructive, true)
  const results: Fields[] = []
  for (const [operationIndex, op] of operations.entries()) {
    const type = op.type as string
    try {
      if (type === 'sync_clips_to_beats' && op.beats === undefined) {
        throw new ClipDomainError(
          'EDITOR_NOT_VISIBLE',
          'sync_clips_to_beats without explicit beats requires an open Clip editor for audio analysis.',
        )
      }
      const result = type === 'relink_media'
        ? await planHeadlessRelink(draft, op, callbacks)
        : type === 'add_clip' || type === 'import_media'
          ? await planHeadlessMedia(draft, op, callbacks)
          : type === 'sync_clips_to_beats'
            ? await syncClipsToBeats(draft, op, { assertCurrent: () => {} })
            : await edits[type as keyof typeof edits](draft, op)
      results.push({ type, ...result })
    } catch (error) {
      throw operationError(error, operationIndex)
    }
  }
  draft.replace(reconcileMulticamAudio(draft.project))
  draft.replace(reconcileGraphicInstances(draft.project))
  if (!callbacks.skipClearConfirmation) {
    requireClearConfirmation(initial, draft)
  }
  return {
    project: draft.project,
    description,
    validateOnly,
    results,
    durationSec: calculateProjectDuration(draft.project),
  }
}

export { calculateProjectDuration } from '../client/openreel/core/timeline/project-duration'
export { NativeDraft, requireClearConfirmation } from '../client/live/native-timeline'
export { SpeedEngine } from '../client/openreel/core/video/speed-engine'
export { syncSpeedEngineForProject } from '../client/live/speed-sync'
