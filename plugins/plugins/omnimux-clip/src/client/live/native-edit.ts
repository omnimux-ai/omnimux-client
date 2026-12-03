import { ClipDomainError } from '../../errors.js'
import { computeProjectNetDiff, validateDraftOption } from '../../timeline/shadowDraft.js'
import { useProjectStore } from '../openreel/web/stores/project-store'
import { cloneProjectForEdit } from '../openreel/web/stores/project/clone-project-for-edit'
import { useTimelineStore } from '../openreel/web/stores/timeline-store'
import { useUIStore } from '../openreel/web/stores/ui-store'
import { CLEARED_LOOP_RANGE, readLoopRange } from '../openreel/web/stores/project/range-history'
import { readOnlyReason } from '../openreel/web/services/project-lock'
import { loadEngineModules } from '../openreel/web/services/lazy-engines'
import { calculateProjectDuration } from '../openreel/core/timeline/project-duration'
import { reconcileGraphicInstances } from '../openreel/core/graphic-templates/instances'
import { reconcileMulticamAudio } from '../openreel/core/multicam/fixed-audio'
import { sourceProjection } from '../../timeline/nativeProjectFields.js'
import { assertSafeFields, boolean, fields, invalid, referenceId, text, type Fields } from './native-input'
import { relinkNativeMedia, stageNativeMedia, type ResolvedNativeMedia } from './native-media'
import { addSolid, editText, setClipEffect, setGrade, setKeyframes, setTextAnimation, setTransform } from './native-overlays'
import { cutTranscriptRanges, importSubtitles, removeMarker, setAudioDucking, setCaptionStyle, setMarker, syncClipsToBeats } from './native-rhythm'
import { liveShadowDrafts } from './live-shadow-drafts'
import { addGraphicInstance, applyEditingTemplateToDraft, removeGraphicInstance, updateGraphicParams } from './native-templates'
import { NativeDraft, addMediaClip, addTrack, addTransition, cutSilences, detachAudio, duplicateClip, freezeFrame, moveClip, removeClip, removeRange, removeTrack,
  removeTransition, requireClearConfirmation, reverseClip, setInOut, setSequence, setSpeed, setSpeedRamp, setTrackState, setVolume, splitClip, trimClip } from './native-timeline'
import type { MediaItem, Project } from '../openreel/core/types/project'

export type { ResolvedNativeMedia } from './native-media'

function operationError(error: unknown, operationIndex: number) {
  const failure = error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? new ClipDomainError(error.code, error.message, { ...('details' in error ? error.details as object : undefined), operationIndex })
    : new ClipDomainError('invalid-json', 'OpenReel could not plan the edit', { operationIndex })
  return Object.assign(failure, { operationIndex })
}

export interface NativeEditOptions {
  assertCurrent: () => void
  revision?: () => number
  revisionEpoch?: number
  /** The caller resolves an approved Host media reference to bytes and its stable content identity. */
  resolveMedia?: (operation: Fields) => ResolvedNativeMedia | null | undefined | Promise<ResolvedNativeMedia | null | undefined>
  decodeAudioBuffer?: (params: { blob: Blob; mediaItem: MediaItem }) => Promise<AudioBuffer>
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

async function planMedia(draft: NativeDraft, op: Fields, options: NativeEditOptions) {
  if (op.type === 'add_clip' && op.mediaType === 'text') return editText(draft, op)
  if (op.type === 'add_clip' && op.mediaId !== undefined) {
    const id = referenceId(op.mediaId, 'mediaId')
    const item = draft.project.mediaLibrary.items.find(item => item.id === id)
    if (!item) throw ClipDomainError.mediaMissing('The mediaId is not in this project')
    return addMediaClip(draft, op, item)
  }
  const { item, reused } = await stageNativeMedia(draft.project, op, options.resolveMedia, options.assertCurrent)
  if (!reused) {
    const { mediaLibrary } = draft.project
    const restored = mediaLibrary.items.some(existing => existing.id === item.id)
    const items = restored ? mediaLibrary.items.map(existing => existing.id === item.id ? item : existing) : [...mediaLibrary.items, item]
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

async function planRelinkMedia(draft: NativeDraft, op: Fields, options: NativeEditOptions) {
  const { project, result } = await relinkNativeMedia(draft.project, op, options.resolveMedia, options.assertCurrent)
  draft.replace(project)
  return result
}

function validateOperationsList(rawOperations: unknown): Fields[] {
  if (rawOperations === undefined) return []
  if (!Array.isArray(rawOperations)) invalid('operations must be an array')
  return rawOperations.map((operation, index) => {
    try {
      const op = fields(operation, `operations[${index}]`)
      if (op.projectId !== undefined) invalid('Target the project on the command, not an individual operation')
      if (typeof op.type !== 'string' || (!Object.hasOwn(edits, op.type) && op.type !== 'add_clip' && op.type !== 'import_media' && op.type !== 'relink_media')) {
        invalid(`operations[${index}].type is unsupported`)
      }
      assertSafeFields(op)
      return op
    } catch (error) {
      throw operationError(error, index)
    }
  })
}

async function applyOperationsToDraft(
  baseProject: Project,
  operations: Fields[],
  confirmDestructive: boolean,
  options: NativeEditOptions,
  current: () => ReturnType<typeof useProjectStore.getState>,
) {
  const draft = new NativeDraft(cloneProjectForEdit(baseProject), confirmDestructive)
  const results: Fields[] = []
  for (const [operationIndex, op] of operations.entries()) {
    const type = op.type as string
    try {
      const result = type === 'relink_media'
        ? await planRelinkMedia(draft, op, { ...options, assertCurrent: current })
        : type === 'add_clip' || type === 'import_media'
          ? await planMedia(draft, op, { ...options, assertCurrent: current })
          : type === 'sync_clips_to_beats'
            ? await syncClipsToBeats(draft, op, { assertCurrent: current, decodeAudioBuffer: options.decodeAudioBuffer })
            : await edits[type as keyof typeof edits](draft, op)
      results.push({ type, ...result })
    } catch (error) {
      throw operationError(error, operationIndex)
    }
    current()
  }
  draft.replace(reconcileMulticamAudio(draft.project))
  draft.replace(reconcileGraphicInstances(draft.project))
  return { draft, results }
}

function assertDraftMatchesLiveState(
  entry: ReturnType<typeof liveShadowDrafts.get>,
  state: ReturnType<typeof useProjectStore.getState>,
  projectId: string,
  currentRevision: number,
  currentRevisionEpoch: number,
) {
  if (
    entry.projectId !== projectId
    || entry.baseRevision !== currentRevision
    || entry.baseRevisionEpoch !== currentRevisionEpoch
    || entry.baseProjectRef !== state.project
    || entry.baseActionExecutorRef !== state.actionExecutor
  ) {
    throw ClipDomainError.revisionConflict(
      currentRevision,
      'The live timeline changed after this shadow draft was opened. Re-read with clip_get and stage a new draft.',
      currentRevisionEpoch,
    )
  }
}

function commitWithInOutSync(
  state: ReturnType<typeof useProjectStore.getState>,
  beforeProject: Project,
  afterProject: Project,
  description: string,
) {
  const inOutChanged = JSON.stringify(beforeProject.timeline.inOut) !== JSON.stringify(afterProject.timeline.inOut)
  const beforeLoopRange = readLoopRange()
  const afterLoopRange = inOutChanged
    ? (afterProject.timeline.inOut
      ? { loopStart: afterProject.timeline.inOut.inSec, loopEnd: afterProject.timeline.inOut.outSec, loopEnabled: true }
      : CLEARED_LOOP_RANGE)
    : undefined
  const commit = state.commitEditSnapshot(
    afterProject,
    description,
    afterLoopRange ? { loopRange: { before: beforeLoopRange, after: afterLoopRange } } : undefined,
  )
  if (!commit.success) throw new ClipDomainError(commit.error?.code === 'READ_ONLY' ? 'READ_ONLY' : 'invalid-json', commit.error?.message ?? 'OpenReel could not commit the edit')
  if (inOutChanged) {
    const timelineStore = useTimelineStore.getState()
    if (afterProject.timeline.inOut) {
      timelineStore.setLoopRange(afterProject.timeline.inOut.inSec, afterProject.timeline.inOut.outSec)
    } else {
      timelineStore.clearLoopRange()
    }
  }
  return commit
}

/** Plan the entire batch off-store; the last synchronous step publishes one native history action. */
export async function executeNativeEdit(args: unknown, options: NativeEditOptions) {
  const request = fields(args, 'clip_edit arguments')
  const description = text(request.description, 'description', 300).trim()
  if (!description) invalid('description is required')
  const validateOnly = boolean(request.validateOnly, 'validateOnly') === true
  const confirmDestructive = boolean(request.confirmDestructive, 'confirmDestructive') === true
  const draftOption = validateDraftOption(request.draft, {
    operations: request.operations,
    validateOnly,
  })
  const operations = validateOperationsList(request.operations)

  options.assertCurrent()
  const owner = useProjectStore.getState()
  if (!owner.hasOpenProject) throw ClipDomainError.previewNotReady('Open the project in Clip')
  const current = () => {
    options.assertCurrent()
    const state = useProjectStore.getState()
    if (!state.hasOpenProject || state.project !== owner.project || state.actionExecutor !== owner.actionExecutor) {
      throw new ClipDomainError('REVISION_CONFLICT', 'The active timeline changed while the edit was being prepared')
    }
    const readOnly = readOnlyReason()
    if (readOnly) throw new ClipDomainError('READ_ONLY', readOnly)
    if (useUIStore.getState().exportState.isExporting || useTimelineStore.getState().playbackLockedReason) invalid('Editing is unavailable while the timeline is locked')
    return state
  }
  const previous = current().getFullProject()
  const hasExplicitRevision = typeof options.revision === 'function'
  const currentRevision = hasExplicitRevision ? options.revision!() : 0
  const currentRevisionEpoch = options.revisionEpoch ?? 0

  if (draftOption === null) {
    const { draft, results } = await applyOperationsToDraft(previous, operations, confirmDestructive, options, current)
    requireClearConfirmation(previous, draft)
    const result = { projectId: previous.id, description, validateOnly, results, durationSec: calculateProjectDuration(draft.project) }
    if (validateOnly) return { ...result, persisted: false, undoStep: false }

    // In the native editor these modules are already warm. Resolve them before
    // the final ownership check so overlay synchronization stays synchronous.
    await loadEngineModules()
    const state = current()
    const commit = commitWithInOutSync(state, previous, draft.project, description)
    return { ...result, undoStep: true, actionId: commit.actionId }
  }

  if (draftOption.action === 'discard') {
    const discarded = liveShadowDrafts.discard(draftOption.draftId!, { projectId: previous.id, sessionKey: 'live' })
    const netDiff = computeProjectNetDiff(discarded.baseProject, discarded.workingProject)
    return {
      projectId: previous.id,
      description,
      validateOnly: false,
      results: [],
      durationSec: calculateProjectDuration(previous),
      ...(hasExplicitRevision ? { revision: currentRevision } : {}),
      persisted: false,
      synchronized: false,
      undoStep: false,
      draft: {
        draftId: discarded.draftId,
        action: 'discard',
        status: 'discarded',
        baseRevision: discarded.baseRevision,
        stagedBatchCount: discarded.stagedBatchCount,
        stagedOperationCount: discarded.stagedOperationCount,
        netDiff,
      },
    }
  }

  if (draftOption.action === 'inspect') {
    const entry = liveShadowDrafts.get(draftOption.draftId!, { projectId: previous.id, sessionKey: 'live' })
    assertDraftMatchesLiveState(entry, owner, previous.id, currentRevision, currentRevisionEpoch)
    const netDiff = computeProjectNetDiff(entry.baseProject, entry.workingProject)
    return {
      projectId: previous.id,
      description,
      validateOnly: false,
      results: [],
      durationSec: calculateProjectDuration(entry.workingProject),
      ...(hasExplicitRevision ? { revision: currentRevision } : {}),
      persisted: false,
      synchronized: false,
      undoStep: false,
      draft: {
        draftId: entry.draftId,
        action: 'inspect',
        status: 'open',
        baseRevision: entry.baseRevision,
        stagedBatchCount: entry.stagedBatchCount,
        stagedOperationCount: entry.stagedOperationCount,
        netDiff,
      },
    }
  }

  if (draftOption.action === 'stage') {
    const existing = draftOption.draftId
      ? liveShadowDrafts.get(draftOption.draftId, { projectId: previous.id, sessionKey: 'live' })
      : null
    if (existing) {
      assertDraftMatchesLiveState(existing, owner, previous.id, currentRevision, currentRevisionEpoch)
    }
    const expectedBatchCount = existing ? existing.stagedBatchCount : 0
    const baseProject = existing ? existing.baseProject : previous
    const workingBase = existing ? existing.workingProject : previous
    const effectiveDestructive = confirmDestructive || Boolean(existing?.confirmDestructive)
    const { draft: nextDraft, results } = await applyOperationsToDraft(workingBase, operations, effectiveDestructive, options, current)
    requireClearConfirmation(baseProject, nextDraft)
    const netDiff = computeProjectNetDiff(baseProject, nextDraft.project)
    if (validateOnly) {
      return {
        projectId: previous.id,
        description,
        validateOnly: true,
        results,
        durationSec: calculateProjectDuration(nextDraft.project),
        ...(hasExplicitRevision ? { revision: currentRevision } : {}),
        persisted: false,
        synchronized: false,
        undoStep: false,
        draft: {
          draftId: existing ? existing.draftId : null,
          action: 'stage',
          status: 'preview',
          baseRevision: existing ? existing.baseRevision : currentRevision,
          stagedBatchCount: expectedBatchCount + 1,
          stagedOperationCount: (existing ? existing.stagedOperationCount : 0) + operations.length,
          netDiff,
        },
      }
    }
    const activeEntry = existing ?? liveShadowDrafts.open({
      projectId: previous.id,
      sessionKey: 'live',
      baseRevision: currentRevision,
      baseRevisionEpoch: currentRevisionEpoch,
      baseProject: previous,
      workingProject: previous,
      baseProjectRef: owner.project,
      baseActionExecutorRef: owner.actionExecutor,
    })
    const updated = liveShadowDrafts.update(activeEntry.draftId, {
      workingProject: nextDraft.project,
      operationCount: operations.length,
      description,
      confirmDestructive: effectiveDestructive,
      expectedBatchCount,
    })
    return {
      projectId: previous.id,
      description,
      validateOnly: false,
      results,
      durationSec: calculateProjectDuration(updated.workingProject),
      ...(hasExplicitRevision ? { revision: currentRevision } : {}),
      persisted: false,
      synchronized: false,
      undoStep: false,
      draft: {
        draftId: updated.draftId,
        action: 'stage',
        status: 'open',
        baseRevision: updated.baseRevision,
        stagedBatchCount: updated.stagedBatchCount,
        stagedOperationCount: updated.stagedOperationCount,
        netDiff,
      },
    }
  }

  // draftOption.action === 'commit'
  const entry = liveShadowDrafts.get(draftOption.draftId!, { projectId: previous.id, sessionKey: 'live' })
  assertDraftMatchesLiveState(entry, owner, previous.id, currentRevision, currentRevisionEpoch)
  const expectedBatchCountBeforeCommit = entry.stagedBatchCount
  const effectiveDestructive = confirmDestructive || entry.confirmDestructive
  let finalProject = cloneProjectForEdit(entry.workingProject)
  let results: Fields[] = []
  if (operations.length > 0) {
    const applied = await applyOperationsToDraft(entry.workingProject, operations, effectiveDestructive, options, current)
    finalProject = applied.draft.project
    results = applied.results
  }
  requireClearConfirmation(entry.baseProject, new NativeDraft(finalProject, effectiveDestructive))
  const netDiff = computeProjectNetDiff(entry.baseProject, finalProject)
  const stagedBatchCount = entry.stagedBatchCount + (operations.length > 0 ? 1 : 0)
  const stagedOperationCount = entry.stagedOperationCount + operations.length
  const durationSec = calculateProjectDuration(finalProject)

  if (validateOnly) {
    return {
      projectId: previous.id,
      description,
      validateOnly: true,
      results,
      durationSec,
      ...(hasExplicitRevision ? { revision: currentRevision } : {}),
      persisted: false,
      synchronized: false,
      undoStep: false,
      compactedNoop: netDiff.isNoop,
      compactedIntoSingleUndo: !netDiff.isNoop,
      draft: {
        draftId: entry.draftId,
        action: 'commit',
        status: 'preview',
        baseRevision: entry.baseRevision,
        stagedBatchCount,
        stagedOperationCount,
        netDiff,
      },
    }
  }

  if (netDiff.isNoop) {
    const currentEntry = liveShadowDrafts.get(entry.draftId, { projectId: previous.id, sessionKey: 'live' })
    if (currentEntry.stagedBatchCount !== expectedBatchCountBeforeCommit) {
      throw ClipDomainError.revisionConflict(currentRevision, 'The shadow draft was modified concurrently before commit.', currentRevisionEpoch)
    }
    liveShadowDrafts.discard(entry.draftId, { projectId: previous.id, sessionKey: 'live' })
    return {
      projectId: previous.id,
      description,
      validateOnly: false,
      results,
      durationSec,
      ...(hasExplicitRevision ? { revision: currentRevision } : {}),
      persisted: false,
      synchronized: false,
      undoStep: false,
      compactedNoop: true,
      compactedIntoSingleUndo: false,
      draft: {
        draftId: entry.draftId,
        action: 'commit',
        status: 'committed_noop',
        baseRevision: entry.baseRevision,
        stagedBatchCount,
        stagedOperationCount,
        netDiff,
      },
    }
  }

  await loadEngineModules()
  const state = current()
  const latestEntry = liveShadowDrafts.get(entry.draftId, { projectId: previous.id, sessionKey: 'live' })
  if (latestEntry.stagedBatchCount !== expectedBatchCountBeforeCommit) {
    throw ClipDomainError.revisionConflict(currentRevision, 'The shadow draft was modified concurrently before commit.', currentRevisionEpoch)
  }
  assertDraftMatchesLiveState(entry, state, state.getFullProject().id, currentRevision, currentRevisionEpoch)
  const commit = commitWithInOutSync(state, entry.baseProject, finalProject, description)
  liveShadowDrafts.discard(entry.draftId, { projectId: previous.id, sessionKey: 'live' })
  return {
    projectId: previous.id,
    description,
    validateOnly: false,
    results,
    durationSec,
    undoStep: true,
    actionId: commit.actionId,
    compactedNoop: false,
    compactedIntoSingleUndo: true,
    draft: {
      draftId: entry.draftId,
      action: 'commit',
      status: 'committed',
      baseRevision: entry.baseRevision,
      stagedBatchCount,
      stagedOperationCount,
      netDiff,
    },
  }
}
