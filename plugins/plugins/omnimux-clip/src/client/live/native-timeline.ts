import { ClipDomainError, safeClipLabel } from '../../errors.js'
import { ActionExecutor } from '../openreel/core/actions/action-executor'
import { DEFAULT_ESSENTIAL_SOUND_OPTIONS } from '../openreel/core/audio/essential-sound'
import { createClipFragment, prepareClipSplit } from '../openreel/core/editing/clip-fragments'
import { planClipSpeedEdit } from '../openreel/core/editing/clip-speed-edit'
import { createMediaClip, planExtract, planLift, pruneTransitions } from '../openreel/core/editing/premiere-edits'
import { planRemoveGaps, planRippleDelete, removeClipsById } from '../openreel/core/editing/ripple-delete'
import { CLIP_SPEED_MAX, CLIP_SPEED_MIN } from '../openreel/core/editing/speed-limits'
import { applyTimelineToolEdits, EPS, validateTimelineToolEdits, type TimelineToolPlan } from '../openreel/core/editing/timeline-tool-edit'
import { graphicInstanceOfClip } from '../openreel/core/graphic-templates/instances'
import { mediaTrimBounds, subclipRange } from '../openreel/core/media/bins'
import { interpretationSpeed } from '../openreel/core/media/interpretation'
import { getCompoundClipId, getTimelineItemCapabilities, getTimelineItems, getTrackItems, resolveTimelineItem } from '../openreel/core/timeline/timeline-items'
import { resolveTimelinePlacement } from '../openreel/core/timeline/timeline-placement'
import { calculateProjectDuration } from '../openreel/core/timeline/project-duration'
import type { MediaItem, Project } from '../openreel/core/types/project'
import { EASING_TYPES, type Clip, type EasingType, type Effect, type EssentialSoundState, type FreezeFrame, type SpeedKeyframe, type Track, type Transition } from '../openreel/core/types/timeline'
import { TRANSITION_TYPES, type TransitionType } from '../openreel/core/types/effects'
import { SpeedEngine } from '../openreel/core/video/speed-engine'
import { getDefaultTransitionParams } from '../openreel/core/video/transition-engine'
import { TRANSITION_ADJACENCY_TOLERANCE } from '../openreel/web/components/editor/timeline/transition-handles'
import { boolean, cssColor, fields, invalid, number, onlyKeys, referenceId, seconds, text, type Fields } from './native-input'
import { computeClipEffectiveDuration, hydrateClipSpeed } from './speed-sync'

const endOf = (item: { startTime: number; duration: number }) => item.startTime + item.duration
const newId = () => crypto.randomUUID()
const motionDenied = () => new ClipDomainError('motion-expression-denied', 'Motion items must be edited in the editor')
const locked = () => new ClipDomainError('TRACK_LOCKED', 'Unlock the affected track before editing')
const destructive = () => new ClipDomainError('CONFIRMATION_REQUIRED', 'Deleting a populated track or clearing the timeline requires confirmation')

export class NativeDraft {
  private readonly executor = new ActionExecutor()
  constructor(
    public project: Project,
    readonly confirmDestructive: boolean,
    readonly allowHostPersistedMedia = false,
  ) {}

  async action(type: string, params: Fields): Promise<void> {
    // The executor validates and applies the same actions as the editor, with
    // no publication or history on this detached project.
    const result = await this.executor.applyRemote({ type, params, id: newId(), timestamp: Date.now() }, this.project)
    if (!result.success) invalid(result.error?.message ?? 'OpenReel rejected the edit')
  }

  plan(plan: TimelineToolPlan): void {
    if (!plan.edits.length) return
    if (plan.edits.some(edit => edit.kind === 'motion'
      || (edit.kind === 'media' && [edit.before, edit.after].some(item => (item as Clip | null)?.metadata?.motionClip)))) throw motionDenied()
    validateTimelineToolEdits(this.project, plan.edits)
    this.project = applyTimelineToolEdits(this.project, plan.edits)
  }

  replace(project: Project): void {
    this.project = { ...project, timeline: { ...project.timeline, duration: calculateProjectDuration(project) } }
  }
}

export function requireTrack(project: Project, value: unknown, writable = true): Track {
  const id = referenceId(value, 'trackId')
  const track = project.timeline.tracks.find(track => track.id === id)
  if (!track) throw ClipDomainError.notFound('The track does not exist in this timeline')
  if (writable && track.locked) throw locked()
  return track
}

export function findFreeTrackId(project: Project, type: Track['type'], startTime: number, duration: number): string | undefined {
  return project.timeline.tracks.find((candidate) =>
    candidate.type === type
    && !candidate.locked
    && !candidate.hidden
    && (type !== 'audio' || !candidate.muted)
    && getTrackItems(project, candidate.id).every((other) => (
      other.startTime + other.duration <= startTime + EPS
      || other.startTime >= startTime + duration - EPS
    )))?.id
}

export function requireItem(project: Project, value: unknown) {
  const id = referenceId(value, 'clipId')
  const item = resolveTimelineItem(project, id)
  if (!item) throw ClipDomainError.notFound('The clip does not exist in this timeline')
  requireTrack(project, item.trackId)
  if (item.kind === 'motion' || (item.kind === 'media' && item.item.metadata?.motionClip)) throw motionDenied()
  return item
}

function requireMediaClip(project: Project, value: unknown) {
  const item = requireItem(project, value)
  if (item.kind !== 'media') invalid('Choose a media clip')
  return item
}

export function requireNewItemId(project: Project, value: unknown): string {
  const id = value === undefined ? newId() : referenceId(value, 'clipId')
  if (resolveTimelineItem(project, id) || project.timeline.subtitles.some(item => item.id === id)) invalid('clipId is already in use')
  return id
}

function visualTrackZIndex(project: Project, trackId: string): number | undefined {
  const visual = project.timeline.tracks.filter(track => track.type !== 'audio')
  const pos = visual.findIndex(track => track.id === trackId)
  return pos < 0 ? undefined : visual.length - 1 - pos
}

function fmtSec(value: number): string {
  return Number.isFinite(value) ? `${Number(value.toFixed(3))}s` : String(value)
}

export interface OverwriteReceipt {
  removedClipIds: string[]
  trimmedClipIds: string[]
  splitClipIds: string[]
}

const OVERWRITE_RECEIPT_KINDS = new Set(['media', 'text', 'shape', 'svg', 'sticker', 'adjustment'])

function subtractIntervals(
  range: { start: number; end: number },
  excluded: readonly { start: number; end: number }[],
): Array<{ start: number; end: number }> {
  let remaining: Array<{ start: number; end: number }> = [range]
  for (const ex of excluded) {
    const next: Array<{ start: number; end: number }> = []
    for (const part of remaining) {
      if (ex.end <= part.start + EPS || ex.start >= part.end - EPS) {
        next.push(part)
        continue
      }
      if (ex.start > part.start + EPS) next.push({ start: part.start, end: ex.start })
      if (ex.end < part.end - EPS) next.push({ start: ex.end, end: part.end })
    }
    remaining = next
  }
  return remaining.filter(part => part.end - part.start > EPS)
}

export function clearOverwriteRange(
  draft: NativeDraft,
  trackId: string,
  startTime: number,
  duration: number,
  excludeItemIds: readonly string[] = [],
): OverwriteReceipt | undefined {
  if (!Number.isFinite(startTime + duration) || duration <= EPS) {
    invalid('The clip must have a positive, finite duration')
  }
  requireTrack(draft.project, trackId)
  const endTime = startTime + duration
  const excludeSet = new Set(excludeItemIds)
  const trackItems = getTrackItems(draft.project, trackId)
  const colliding = trackItems.filter(item =>
    !excludeSet.has(item.id)
    && item.startTime < endTime - EPS
    && endOf(item) > startTime + EPS)
  if (!colliding.length) return undefined

  for (const item of colliding) {
    if (item.kind === 'motion' || (item.kind === 'media' && item.item.metadata?.motionClip)) {
      throw motionDenied()
    }
    if (graphicInstanceOfClip(draft.project, item.id)) {
      throw new ClipDomainError('graphic-member-readonly', 'Cannot overwrite a graphic template member clip; remove or ungroup its graphic instance first.')
    }
  }

  const excludedIntervals = trackItems
    .filter(item => excludeSet.has(item.id))
    .map(item => ({ start: item.startTime, end: endOf(item) }))
    .sort((a, b) => a.start - b.start)
  const hasPreExistingOverlap = colliding.some(item =>
    excludedIntervals.some(ex => item.startTime < ex.end - EPS && endOf(item) > ex.start + EPS))

  const removedSet = new Set<string>()
  const trimmedSet = new Set<string>()
  const splitSet = new Set<string>()
  const recordEdits = (plan: TimelineToolPlan) => {
    for (const edit of plan.edits) {
      if (!OVERWRITE_RECEIPT_KINDS.has(edit.kind)) continue
      if (edit.before && !edit.after) {
        if (splitSet.has(edit.id)) splitSet.delete(edit.id)
        else {
          trimmedSet.delete(edit.id)
          removedSet.add(edit.id)
        }
      } else if (edit.before && edit.after) {
        if (!splitSet.has(edit.id)) trimmedSet.add(edit.id)
      } else if (!edit.before && edit.after) {
        splitSet.add(edit.id)
      }
    }
  }

  if (hasPreExistingOverlap) {
    const filterExcluded = <T extends { id: string }>(items: readonly T[] | undefined): T[] | undefined => (
      items ? items.filter(item => !excludeSet.has(item.id)) : undefined
    )
    const scratch: Project = {
      ...draft.project,
      timeline: {
        ...draft.project.timeline,
        tracks: draft.project.timeline.tracks.map(track =>
          track.id === trackId
            ? { ...track, clips: track.clips.filter(clip => !excludeSet.has(clip.id)) }
            : track),
      },
      ...(draft.project.textClips ? { textClips: filterExcluded(draft.project.textClips) } : {}),
      ...(draft.project.shapeClips ? { shapeClips: filterExcluded(draft.project.shapeClips) } : {}),
      ...(draft.project.svgClips ? { svgClips: filterExcluded(draft.project.svgClips) } : {}),
      ...(draft.project.stickerClips ? { stickerClips: filterExcluded(draft.project.stickerClips) } : {}),
      ...(draft.project.adjustmentLayers ? { adjustmentLayers: filterExcluded(draft.project.adjustmentLayers) } : {}),
      ...(draft.project.motionInstances ? { motionInstances: filterExcluded(draft.project.motionInstances) } : {}),
    }
    const plan = planLift(scratch, { start: startTime, end: endTime }, newId(), [trackId])
    const affectedIds = new Set(plan.edits.filter(e => OVERWRITE_RECEIPT_KINDS.has(e.kind) && !e.after).map(e => e.id))
    const filtered = plan.edits.filter(edit => {
      if (edit.kind !== 'transition') return true
      const tr = edit.before as Transition | null
      if (!tr) return true
      const touchesExcluded = excludeSet.has(tr.clipAId) || (tr.clipBId !== undefined && excludeSet.has(tr.clipBId))
      const touchesAffected = affectedIds.has(tr.clipAId) || (tr.clipBId !== undefined && affectedIds.has(tr.clipBId))
      return !(touchesExcluded && !touchesAffected)
    })
    const safePlan = { ...plan, edits: filtered }
    recordEdits(safePlan)
    draft.plan(safePlan)
  } else {
    const subRanges = subtractIntervals({ start: startTime, end: endTime }, excludedIntervals)
      .sort((a, b) => b.start - a.start)
    for (const range of subRanges) {
      const plan = planLift(draft.project, range, newId(), [trackId])
      if (!plan.edits.length) continue
      recordEdits(plan)
      draft.plan(plan)
    }
  }

  const removedClipIds = [...removedSet].sort()
  const trimmedClipIds = [...trimmedSet].sort()
  const splitClipIds = [...splitSet].sort()
  if (!removedClipIds.length && !trimmedClipIds.length && !splitClipIds.length) return undefined
  return { removedClipIds, trimmedClipIds, splitClipIds }
}

export function requirePlacement(project: Project, trackId: string, startTime: number, duration: number, excludeItemIds?: string[]): void {
  if (!Number.isFinite(startTime + duration) || duration <= EPS) invalid('The clip must have a positive, finite duration')
  const placement = resolveTimelinePlacement(project, { targetTrackId: trackId, startTime, duration, policy: 'gap', excludeItemIds })
  if (!placement.ok) {
    if (placement.reason === 'overlap') {
      const excludeSet = new Set(excludeItemIds ?? [])
      const endTime = startTime + duration
      const colliding = getTrackItems(project, trackId)
        .filter(item => !excludeSet.has(item.id) && item.startTime < endTime - EPS && endOf(item) > startTime + EPS)
        .slice(0, 5)
        .map(item => `${item.id} [${fmtSec(item.startTime)}..${fmtSec(endOf(item))}]`)
      const suffix = colliding.length ? `: ${colliding.join(', ')}` : ''
      throw ClipDomainError.clipOverlap(
        `clips overlap on track ${trackId} for range [${fmtSec(startTime)}..${fmtSec(endTime)}]${suffix}. Pass overwrite: true to replace/trim colliding clips on this track, or use another track / free interval.`,
      )
    }
    if (placement.reason === 'track-locked') throw locked()
    throw ClipDomainError.notFound('The destination track does not exist')
  }
}

export async function addTrack(draft: NativeDraft, operation: Fields, role?: Track['role']): Promise<{ trackId: string; index: number; zIndex?: number }> {
  const trackType = operation.trackType ?? operation.kind
  if (trackType !== 'video' && trackType !== 'audio' && trackType !== 'image' && trackType !== 'text' && trackType !== 'graphics') {
    invalid('trackType must be video, audio, image, text or graphics')
  }
  const { project } = draft
  const trackId = operation.trackId === undefined ? newId() : referenceId(operation.trackId, 'trackId')
  if (project.timeline.tracks.some(track => track.id === trackId)) invalid('trackId is already in use')
  const position = operation.position === undefined ? (trackType === 'text' || trackType === 'graphics' ? 0 : undefined)
    : number(operation.position, 'position', 0, project.timeline.tracks.length)
  if (position !== undefined && !Number.isInteger(position)) invalid('position must be a track index')
  const name = operation.name === undefined ? undefined : text(operation.name, 'name', 256).trim()
  if (name === '') invalid('Track name is required')
  await draft.action('track/add', { trackType, trackId, position, name, role })
  const index = draft.project.timeline.tracks.findIndex(track => track.id === trackId)
  const zIndex = visualTrackZIndex(draft.project, trackId)
  return { trackId, index, ...(zIndex !== undefined ? { zIndex } : {}) }
}

export async function setTrackState(draft: NativeDraft, operation: Fields) {
  const track = requireTrack(draft.project, operation.trackId, false)
  const state = operation.state === undefined ? operation : fields(operation.state, 'track state')
  const muted = boolean(state.muted ?? state.isMuted, 'muted')
  const solo = boolean(state.solo ?? state.isSolo, 'solo')
  const isLocked = boolean(state.locked ?? state.isLocked, 'locked')
  const hiddenValue = boolean(state.hidden ?? state.isHidden, 'hidden')
  const visible = boolean(state.visible ?? state.isVisible, 'visible')
  const hidden = hiddenValue ?? (visible === undefined ? undefined : !visible)
  const gainDb = state.gainDb === undefined ? undefined : number(state.gainDb, 'gainDb', -60, 12)
  const name = state.name === undefined ? undefined : text(state.name, 'name', 256).trim()
  if (name === '' || [muted, solo, isLocked, hidden, gainDb, name].every(value => value === undefined)) invalid('Provide a track state change')
  const trackId = track.id
  if (name !== undefined) await draft.action('track/rename', { trackId, name })
  if (muted !== undefined) await draft.action('track/mute', { trackId, muted })
  if (solo !== undefined) await draft.action('track/solo', { trackId, solo })
  if (hidden !== undefined) await draft.action('track/hide', { trackId, hidden })
  if (isLocked !== undefined) await draft.action('track/lock', { trackId, locked: isLocked })
  if (gainDb !== undefined) {
    const latestTrack = requireTrack(draft.project, trackId, false)
    const linearVolume = Math.min(4, Math.max(0, Number((10 ** (gainDb / 20)).toFixed(6))))
    await draft.action('audioRack/set', {
      target: trackId,
      rack: {
        effects: latestTrack.audioRack?.effects ?? [],
        ...(latestTrack.audioRack?.pan !== undefined ? { pan: latestTrack.audioRack.pan } : {}),
        volume: linearVolume,
      },
    })
  }
  return {
    trackId,
    ...(solo !== undefined ? { solo } : {}),
    ...(gainDb !== undefined ? { gainDb } : {}),
  }
}

export async function removeTrack(draft: NativeDraft, operation: Fields) {
  const track = requireTrack(draft.project, operation.trackId)
  const items = getTrackItems(draft.project, track.id)
  if (items.length && !draft.confirmDestructive) throw destructive()
  if (items.some(item => item.kind === 'motion' || (item.kind === 'media' && item.item.metadata?.motionClip))) throw motionDenied()
  // Native deletion detaches masks/particles/nests alongside media.
  draft.replace(removeClipsById(draft.project, new Set(items.map(item => item.id))))
  await draft.action('track/remove', { trackId: track.id })
  return { trackId: track.id }
}

export function requireClearConfirmation(before: Project, draft: NativeDraft): void {
  const hasItems = (project: Project) => getTimelineItems(project).some(item => project.timeline.tracks.some(track => track.id === item.trackId))
    || project.timeline.subtitles.length > 0
  if (!draft.confirmDestructive && hasItems(before) && !hasItems(draft.project)) throw destructive()
}

function requireSourceRange(
  project: Project,
  clip: Pick<Clip, 'mediaId' | 'metadata' | 'outPoint'> & { id?: string },
  start: number,
  end: number,
): void {
  const media = project.mediaLibrary.items.find(item => item.id === clip.mediaId)
  const compoundId = getCompoundClipId(clip)
  const compound = project.compoundClips?.find(item => item.id === compoundId)
  const restricted = mediaTrimBounds(media)
  const sourceMin = restricted?.min ?? 0
  const sourceEnd = restricted?.max ?? (media?.type === 'image' ? Infinity : compound?.content.duration ?? media?.metadata.duration ?? clip.outPoint)
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start + EPS)
    || start < sourceMin - EPS || end > sourceEnd + EPS) {
    const fmtSec = (value: number) => (Number.isFinite(value) ? `${Number(value.toFixed(3))}s` : 'unbounded')
    const label = safeClipLabel(media?.name, '')
    const parts = [`mediaId=${clip.mediaId}${label ? ` "${label}"` : ''}`]
    if (clip.id) parts.push(`clipId=${clip.id}`)
    const reasons: string[] = []
    if (!Number.isFinite(start) || !Number.isFinite(end)) reasons.push('range must be finite seconds')
    else {
      if (!(end > start + EPS)) reasons.push('requested range must have positive duration')
      if (start < sourceMin - EPS) reasons.push(`underflows start by ${fmtSec(sourceMin - start)}`)
      if (end > sourceEnd + EPS) reasons.push(`exceeds end by ${fmtSec(end - sourceEnd)}`)
    }
    invalid(`The edit exceeds the source bounds (${parts.join(', ')}; requested ${fmtSec(start)}..${fmtSec(end)}, available ${fmtSec(sourceMin)}..${fmtSec(sourceEnd)}; ${reasons.join(', ')}). Clamp sourceInSec/sourceOutSec or durationSec within available bounds.`)
  }
}

function mediaTrackAccepts(track: Track, media: MediaItem): boolean {
  return media.type === 'audio' ? track.type === 'audio' : track.type === 'video' || (media.type === 'image' && track.type === 'image')
}

export async function addMediaClip(draft: NativeDraft, operation: Fields, media: MediaItem, importPlacement = false) {
  const { project } = draft
  const trackId = operation.trackId ?? (importPlacement ? project.timeline.tracks.find(track => !track.locked && mediaTrackAccepts(track, media))?.id : undefined)
  const track = requireTrack(project, trackId)
  if (!mediaTrackAccepts(track, media)) invalid('Choose a compatible media track')
  const hasMediaBytes = Boolean(media.blob || media.fileHandle || media.nativeSource || (draft.allowHostPersistedMedia && media.missing === false))
  if (media.isPlaceholder || !hasMediaBytes) throw ClipDomainError.mediaMissing('The source media must be available in the editor')
  const window = subclipRange(media)
  const startTime = seconds(operation, 'startSec', 'startTimeMs') ?? (operation.append === false ? 0 : getTrackItems(project, track.id).reduce((end, item) => Math.max(end, endOf(item)), 0))
  const inPoint = seconds(operation, 'sourceInSec', 'sourceInMs') ?? window?.start ?? 0
  const duration = seconds(operation, 'durationSec', 'durationMs')
  const typedSpeed = operation.speed === undefined ? undefined : number(operation.speed, 'speed', CLIP_SPEED_MIN, CLIP_SPEED_MAX)
  const rate = typedSpeed ?? (duration === undefined && !window ? interpretationSpeed(media) : 1)
  const defaultOutPoint = media.type === 'image' ? inPoint + 5 : window?.end ?? media.metadata.duration
  const outPoint = seconds(operation, 'sourceOutSec', 'sourceOutMs') ?? (duration === undefined ? defaultOutPoint : inPoint + duration * rate)
  requireSourceRange(project, { mediaId: media.id, outPoint }, inPoint, outPoint)
  const timedDuration = (outPoint - inPoint) / rate
  if (duration !== undefined && Math.abs(duration - timedDuration) > EPS) invalid('Duration must match the source range at the selected speed')
  const overwrite = boolean(operation.overwrite, 'overwrite') === true
  const overwritten = overwrite ? clearOverwriteRange(draft, track.id, startTime, timedDuration) : undefined
  requirePlacement(draft.project, track.id, startTime, timedDuration)
  const clipId = requireNewItemId(draft.project, operation.clipId)
  const clip = {
    ...createMediaClip(media, track.id, clipId),
    startTime, duration: timedDuration, inPoint, outPoint,
    volume: operation.volume === undefined ? 1 : number(operation.volume, 'volume', 0, 2),
    ...(rate !== 1 ? { speed: rate } : {}),
  }
  await draft.action('clip/add', { trackId: track.id, clipId, mediaId: media.id, startTime, sourceClip: clip })
  return { clipId, trackId: track.id, mediaId: media.id, startSec: startTime, durationSec: timedDuration, ...(overwritten ? { overwritten } : {}) }
}

export function splitClip(draft: NativeDraft, operation: Fields) {
  const { item: clip, id } = requireMediaClip(draft.project, operation.clipId)
  const atSec = seconds(operation, 'atSec', 'atMs')
  if (atSec === undefined || atSec - clip.startTime < 0.08 - EPS || endOf(clip) - atSec < 0.08 - EPS) {
    invalid('Split time must leave at least 80ms on either side')
  }
  const plan = prepareClipSplit(draft.project, id, atSec, newId())
  draft.plan(plan)
  return { clipId: id, rightClipId: plan.rightClipId, atSec }
}

export function preserveTransitions(project: Project, reference: Project): Project {
  const pruned = pruneTransitions(project, reference)
  return {
    ...pruned,
    timeline: {
      ...pruned.timeline,
      tracks: pruned.timeline.tracks.map(track => {
        const clips = new Map(track.clips.map(clip => [clip.id, clip]))
        return { ...track, transitions: track.transitions.map(transition => ({
          ...transition,
          duration: Math.min(transition.duration, clips.get(transition.clipAId)!.duration,
            transition.clipBId === undefined ? Infinity : clips.get(transition.clipBId)!.duration),
        })) }
      }),
    },
  }
}

export function trimClip(draft: NativeDraft, operation: Fields) {
  const initial = draft.project
  const { item: clip, id, trackId } = requireMediaClip(initial, operation.clipId)
  const start = seconds(operation, 'startSec', 'startTimeMs')
  const duration = seconds(operation, 'durationSec', 'durationMs')
  const inPoint = seconds(operation, 'sourceInSec', 'sourceInMs')
  const outPoint = seconds(operation, 'sourceOutSec', 'sourceOutMs')
  if ([start, duration, inPoint, outPoint].every(value => value === undefined)) invalid('Provide a trim time')
  const retime = [duration, inPoint, outPoint].some(value => value !== undefined)
  if (retime && (clip.speedKeyframes?.length || clip.freezeFrames?.length)) invalid('Use the editor to trim a clip with nonlinear speed')
  const rate = Math.abs(clip.speed ?? 1)
  if (!(rate > 0) || !Number.isFinite(rate)) invalid('The clip has an invalid playback rate')
  const reversed = clip.reversed || (clip.speed ?? 1) < 0
  let sourceIn = inPoint ?? clip.inPoint
  let sourceOut = outPoint ?? clip.outPoint
  if (duration !== undefined) {
    if (outPoint === undefined && (!reversed || inPoint !== undefined)) sourceOut = sourceIn + duration * rate
    else if (inPoint === undefined) sourceIn = sourceOut - duration * rate
  }
  const nextDuration = retime ? (sourceOut - sourceIn) / rate : clip.duration
  if (retime) requireSourceRange(initial, clip, sourceIn, sourceOut)
  if (duration !== undefined && Math.abs(duration - nextDuration) > EPS) invalid('Duration must match the source range at the selected speed')
  const startTime = start ?? clip.startTime
  const overwrite = boolean(operation.overwrite, 'overwrite') === true
  const overwritten = overwrite ? clearOverwriteRange(draft, trackId, startTime, nextDuration, [id]) : undefined
  requirePlacement(draft.project, trackId, startTime, nextDuration, [id])
  const offset = (reversed ? clip.outPoint - sourceOut : sourceIn - clip.inPoint) / rate
  const trimmed = retime ? createClipFragment(clip, { startTime, duration: nextDuration, fromTime: clip.startTime + offset, inserted: false }, id, draft.project) : { ...clip, startTime }
  const track = requireTrack(draft.project, trackId)
  const currentClip = track.clips.find(candidate => candidate.id === id) ?? clip
  draft.plan({ label: 'Trim clip', delta: 0, edits: [{ kind: 'media', id, trackId, index: track.clips.indexOf(currentClip), before: currentClip,
    after: { ...trimmed, inPoint: sourceIn, outPoint: sourceOut } }] })
  draft.replace(preserveTransitions(draft.project, initial))
  return { clipId: id, startSec: startTime, durationSec: nextDuration, sourceInSec: sourceIn, sourceOutSec: sourceOut, ...(overwritten ? { overwritten } : {}) }
}

export async function moveClip(draft: NativeDraft, operation: Fields) {
  const item = requireItem(draft.project, operation.clipId)
  const initial = { ...draft.project, timeline: { ...draft.project.timeline } }
  const from = requireTrack(initial, item.trackId)
  const to = requireTrack(initial, operation.trackId ?? operation.toTrackId ?? from.id)
  if (from.type !== to.type) invalid('Moving a clip across tracks requires tracks of the same type')
  const startTime = seconds(operation, 'startSec', 'startTimeMs') ?? seconds(operation, 'toSec', 'toMs')
  if (startTime === undefined) invalid('startSec is required')
  const overwrite = boolean(operation.overwrite, 'overwrite') === true
  const overwritten = overwrite ? clearOverwriteRange(draft, to.id, startTime, item.duration, [item.id]) : undefined
  requirePlacement(draft.project, to.id, startTime, item.duration, [item.id])
  if (item.kind === 'media') {
    await draft.action('clip/move', { clipId: item.id, trackId: to.id, startTime })
    const next = draft.project
    draft.replace({
      ...next,
      ...(next.nestedInstances ? { nestedInstances: next.nestedInstances.map(instance => instance.id === item.id ? { ...instance, trackId: to.id, startTime } : instance) } : {}),
      ...(next.particleEffects ? { particleEffects: next.particleEffects.map(effect => effect.clipId === item.id && effect.clipStartTime !== undefined
        ? { ...effect, clipStartTime: effect.clipStartTime + startTime - item.startTime } : effect) } : {}),
    })
    draft.replace(preserveTransitions(draft.project, initial))
  } else if (item.kind === 'text' || item.kind === 'shape' || item.kind === 'svg' || item.kind === 'sticker') {
    await draft.action(`${item.kind}/update`, { clipId: item.id, updates: { trackId: to.id, startTime } })
  } else invalid('This timeline item needs its native inspector to move')
  return { clipId: item.id, trackId: to.id, startSec: startTime, ...(overwritten ? { overwritten } : {}) }
}

export async function removeClip(draft: NativeDraft, operation: Fields) {
  const item = requireItem(draft.project, operation.clipId)
  const ripple = boolean(operation.ripple, 'ripple') === true
  if (item.kind === 'media') {
    if (ripple) draft.plan(planRippleDelete(draft.project, [item.id], newId()))
    else draft.replace(pruneTransitions(removeClipsById(draft.project, new Set([item.id])), draft.project))
  } else if (item.kind === 'text' || item.kind === 'shape' || item.kind === 'svg' || item.kind === 'sticker') {
    if (ripple) draft.plan(planExtract(draft.project, { start: item.startTime, end: endOf(item) }, newId(), [item.trackId]))
    else await draft.action(`${item.kind}/remove`, { clipId: item.id })
  } else invalid('This timeline item needs its native inspector to remove')
  return { clipId: item.id }
}

function exactRange(operation: Fields) {
  const start = seconds(operation, 'fromSec', 'fromMs')
  const end = seconds(operation, 'toSec', 'toMs')
  if (start === undefined || end === undefined || end <= start + EPS) invalid('Provide fromSec < toSec')
  return { start, end }
}

export function removeRange(draft: NativeDraft, operation: Fields, range = exactRange(operation), ripple = boolean(operation.ripple, 'ripple') !== false) {
  const { project } = draft
  const tracks = operation.trackId === undefined ? undefined : [requireTrack(project, operation.trackId).id]
  if (range.end > calculateProjectDuration(project) + EPS) invalid('The range exceeds the timeline duration')
  if (!tracks && project.timeline.tracks.some(track => track.locked && getTrackItems(project, track.id).some(item =>
    endOf(item) > range.start + EPS && (ripple || item.startTime < range.end - EPS)))) throw locked()
  const plan = (ripple ? planExtract : planLift)(project, range, newId(), tracks)
  draft.plan(plan)
  const clipEdits = plan.edits.filter(edit => edit.kind === 'media' || edit.kind === 'text')
  return { fromSec: range.start, toSec: range.end, removedClipIds: clipEdits.filter(edit => !edit.after).map(edit => edit.id), createdClipIds: clipEdits.filter(edit => !edit.before).map(edit => edit.id) }
}

export function cutSilences(draft: NativeDraft, operation: Fields) {
  if (operation.silences !== undefined && !Array.isArray(operation.silences)) invalid('silences must be an array of ranges')
  if (Array.isArray(operation.silences) && operation.silences.length) {
    const ranges = operation.silences.map(range => exactRange(fields(range, 'silence range'))).sort((a, b) => b.start - a.start)
    if (ranges.some((range, i) => i && range.end > ranges[i - 1].start + EPS)) invalid('Silence ranges overlap')
    const removed = ranges.map(range => removeRange(draft, operation, range, true))
    return { mode: 'ranges', count: removed.length, removed }
  }
  const minSilenceSec = seconds(operation, 'minSilenceSec', 'minSilenceMs') ?? 0.3
  const tracks = operation.trackId === undefined ? draft.project.timeline.tracks.filter(track => track.type === 'audio' || track.type === 'video')
    : [requireTrack(draft.project, operation.trackId)]
  let closed = 0
  for (const track of tracks) {
    if (track.locked) throw locked()
    const plan = planRemoveGaps(draft.project, track.id, newId(), minSilenceSec)
    closed += plan.edits.filter(edit => edit.kind === 'media').length
    draft.plan(plan)
  }
  return { mode: 'gap-close', closed, minSilenceSec }
}

const VALID_SPEED_EASINGS = new Set<string>(
  EASING_TYPES.filter((easing) => easing !== 'bezier' && !easing.includes('Back') && !easing.includes('Elastic')),
)

export function setSpeed(draft: NativeDraft, operation: Fields) {
  const { item: clip, id, trackId } = requireMediaClip(draft.project, operation.clipId)
  const speed = number(operation.speed, 'speed', CLIP_SPEED_MIN, CLIP_SPEED_MAX)
  const duration = computeClipEffectiveDuration(clip, { speed })
  requirePlacement(draft.project, trackId, clip.startTime, duration, [id])
  draft.plan(planClipSpeedEdit(draft.project, [id], { speed }, { ripple: false }, newId()))
  return { clipId: id, speed, durationSec: duration }
}

export function setSpeedRamp(draft: NativeDraft, operation: Fields) {
  const initial = draft.project
  const { item: clip, id, trackId } = requireMediaClip(initial, operation.clipId)
  const track = requireTrack(initial, trackId)
  const sourceSpan = clip.outPoint - clip.inPoint
  if (!(sourceSpan > 0) || !Number.isFinite(sourceSpan)) {
    invalid('The clip must have a positive source range for speed ramping')
  }
  const clear = boolean(operation.clear, 'clear') === true
  const pitchCorrection = operation.pitchCorrection === undefined
    ? clip.pitchCorrection
    : boolean(operation.pitchCorrection, 'pitchCorrection')
  const rawKeyframes = operation.keyframes
  const rampCleared = clear || (Array.isArray(rawKeyframes) && rawKeyframes.length === 0)

  if (clear && Array.isArray(rawKeyframes) && rawKeyframes.length > 0) {
    invalid('Do not pass non-empty keyframes with clear=true')
  }
  if (!rampCleared && rawKeyframes === undefined) {
    invalid('keyframes or clear=true is required for set_speed_ramp')
  }

  let nextKeyframes: SpeedKeyframe[] | undefined
  if (!rampCleared) {
    if (!Array.isArray(rawKeyframes) || rawKeyframes.length < 2 || rawKeyframes.length > 20) {
      invalid('keyframes must contain between 2 and 20 points when applying a speed ramp')
    }
    let lastTime = -1
    nextKeyframes = rawKeyframes.map((entry, index) => {
      const kf = fields(entry, `keyframes[${index}]`)
      onlyKeys(kf, ['timeSec', 'speed', 'easing'], `keyframes[${index}]`)
      const timeSec = number(kf.timeSec, `keyframes[${index}].timeSec`, 0, sourceSpan)
      if (index > 0 && timeSec <= lastTime + 1e-4) {
        invalid(`keyframes[${index}].timeSec must be strictly increasing within [0, ${sourceSpan}]`)
      }
      lastTime = timeSec
      const speed = number(kf.speed, `keyframes[${index}].speed`, CLIP_SPEED_MIN, CLIP_SPEED_MAX)
      const easingRaw = kf.easing ?? 'linear'
      if (typeof easingRaw !== 'string' || !VALID_SPEED_EASINGS.has(easingRaw)) {
        invalid(`Unsupported speed ramp easing "${String(easingRaw)}"`)
      }
      return {
        id: newId(),
        time: timeSec,
        speed,
        easing: easingRaw as EasingType,
      }
    })
  }

  const duration = computeClipEffectiveDuration(clip, {
    speedKeyframes: nextKeyframes ?? [],
    pitchCorrection,
  })
  requirePlacement(initial, trackId, clip.startTime, duration, [id])
  const { speedKeyframes: _priorRamp, ...baseClip } = clip
  const ratio = clip.duration > 0 ? duration / clip.duration : 1
  const rescaledKeyframes = clip.keyframes.length > 0 && Number.isFinite(ratio) && ratio > 0
    ? clip.keyframes.map((kf) => ({ ...kf, time: Math.min(duration, Math.max(0, kf.time * ratio)) }))
    : clip.keyframes
  const updatedClip: Clip = {
    ...baseClip,
    duration,
    keyframes: rescaledKeyframes,
    ...(nextKeyframes ? { speedKeyframes: nextKeyframes } : {}),
    ...(pitchCorrection !== undefined ? { pitchCorrection } : {}),
  }
  draft.plan({
    label: rampCleared ? 'Clear speed ramp' : 'Set speed ramp',
    delta: 0,
    edits: [{
      kind: 'media',
      id,
      trackId,
      index: track.clips.indexOf(clip),
      before: clip,
      after: updatedClip,
    }],
  })
  draft.replace(preserveTransitions(draft.project, initial))
  return {
    clipId: id,
    durationSec: duration,
    keyframeCount: nextKeyframes?.length ?? 0,
    pitchCorrection: pitchCorrection ?? true,
    rampCleared,
  }
}

export async function setVolume(draft: NativeDraft, operation: Fields) {
  const { item: clip, id, trackId } = requireMediaClip(draft.project, operation.clipId)
  const volume = operation.volume === undefined ? clip.volume : number(operation.volume, 'volume', 0, 2)
  const muted = boolean(operation.muted ?? operation.isMuted ?? operation.mute, 'muted')
  const fadeInSec = seconds(operation, 'fadeInSec', 'fadeInMs')
  const fadeOutSec = seconds(operation, 'fadeOutSec', 'fadeOutMs')
  const voiceIsolation = boolean(operation.voiceIsolation, 'voiceIsolation')
  if ([operation.volume, muted, fadeInSec, fadeOutSec, voiceIsolation].every(value => value === undefined)) {
    invalid('Provide volume, muted, fadeInSec, fadeOutSec, or voiceIsolation')
  }
  if (operation.volume !== undefined || muted !== undefined) {
    if (muted !== undefined) {
      // Native zero-gain effect also silences an existing volume automation lane.
      const muteEffect = clip.audioEffects.find(effect => effect.metadata?.clipToolMute === true)
      const audioEffects = clip.audioEffects.filter(effect => effect !== muteEffect)
      if (muted) audioEffects.push(muteEffect ?? { id: newId(), type: 'gain', enabled: true, params: { value: 0 }, metadata: { clipToolMute: true } })
      const track = requireTrack(draft.project, trackId)
      draft.plan({ label: 'Set clip sound', delta: 0, edits: [{ kind: 'media', id, trackId, index: track.clips.indexOf(clip), before: clip, after: { ...clip, volume, audioEffects } }] })
    } else {
      await draft.action('audio/setVolume', { clipId: id, volume })
    }
  }
  if (fadeInSec !== undefined || fadeOutSec !== undefined) {
    const latest = requireMediaClip(draft.project, id).item
    const nextFadeIn = fadeInSec ?? latest.fade?.fadeIn ?? 0
    const nextFadeOut = fadeOutSec ?? latest.fade?.fadeOut ?? 0
    if (nextFadeIn < 0 || nextFadeOut < 0 || nextFadeIn + nextFadeOut > latest.duration + 1e-6) {
      invalid('fadeInSec + fadeOutSec must not exceed the clip duration')
    }
    await draft.action('audio/setFade', {
      clipId: id,
      ...(fadeInSec !== undefined ? { fadeIn: fadeInSec } : {}),
      ...(fadeOutSec !== undefined ? { fadeOut: fadeOutSec } : {}),
    })
  }
  if (voiceIsolation !== undefined) {
    const latest = requireMediaClip(draft.project, id).item
    for (const effect of latest.audioEffects) {
      if (effect.metadata?.clipToolVoiceIsolation === true) {
        await draft.action('audio/removeEffect', { clipId: id, effectId: effect.id })
      }
    }
    const priorState = latest.metadata?.essentialSound as EssentialSoundState | undefined
    if (voiceIsolation) {
      const isolationState: EssentialSoundState = {
        ...priorState,
        options: {
          ...DEFAULT_ESSENTIAL_SOUND_OPTIONS,
          ...priorState?.options,
          repair: true,
          reduceNoise: true,
          reduceRumble: true,
        },
      }
      await draft.action('audio/setEssentialSound', {
        clipId: id,
        audioType: 'dialogue',
        state: isolationState,
      })
      const highpass: Effect = {
        id: newId(),
        type: 'eq',
        enabled: true,
        params: { bands: [{ type: 'highpass', frequency: 100, gain: 0, q: 0.9 }] },
        metadata: { clipToolVoiceIsolation: true },
      }
      const denoise: Effect = {
        id: newId(),
        type: 'noiseReduction',
        enabled: true,
        params: { threshold: -40, reduction: 0.5, attack: 10, release: 100, focus: 'speech' },
        metadata: { clipToolVoiceIsolation: true },
      }
      await draft.action('audio/addEffect', { clipId: id, effect: highpass })
      await draft.action('audio/addEffect', { clipId: id, effect: denoise })
    } else if (priorState) {
      await draft.action('audio/setEssentialSound', {
        clipId: id,
        audioType: latest.audioType ?? 'dialogue',
        state: {
          ...priorState,
          options: {
            ...DEFAULT_ESSENTIAL_SOUND_OPTIONS,
            ...priorState.options,
            repair: false,
            reduceNoise: false,
            reduceRumble: false,
          },
        },
      })
    }
  }
  const finalClip = requireMediaClip(draft.project, id).item
  return {
    clipId: id,
    volume: finalClip.volume,
    muted: finalClip.audioEffects.some(effect => effect.metadata?.clipToolMute === true),
    fadeInSec: finalClip.fade?.fadeIn ?? 0,
    fadeOutSec: finalClip.fade?.fadeOut ?? 0,
    voiceIsolation: finalClip.metadata?.essentialSound?.options?.repair === true
      || finalClip.audioEffects.some(effect => effect.type === 'noiseReduction' && effect.enabled !== false),
  }
}

export async function addTransition(draft: NativeDraft, operation: Fields) {
  const { project } = draft
  const first = requireMediaClip(project, operation.clipAId ?? operation.clipId)
  const track = requireTrack(project, first.trackId)
  const transitionName = operation.transition ?? operation.transitionType ?? 'crossfade'
  const type = (transitionName === 'fadeblack' ? 'dipToBlack' : transitionName) as TransitionType
  if (!TRANSITION_TYPES.includes(type)) invalid('Choose an OpenReel transition type')
  if (!getTimelineItemCapabilities(first).transitionSource) invalid('Choose a picture clip for the transition')
  const edge = operation.edge
  if (edge !== undefined && edge !== 'in' && edge !== 'out') invalid('edge must be in or out')
  const secondId = operation.clipBId ?? operation.nextClipId
  const second = secondId === undefined ? undefined : requireMediaClip(project, secondId)
  if (second && (edge !== undefined || second.trackId !== first.trackId || second.id === first.id || !getTimelineItemCapabilities(second).transitionSource
    || Math.abs(second.startTime - endOf(first)) > TRANSITION_ADJACENCY_TOLERANCE)) invalid('Two-clip transitions require adjacent picture clips on the same track')
  const duration = seconds(operation, 'durationSec', 'durationMs') ?? 0.4
  if (duration <= EPS || duration > Math.min(first.duration, second?.duration ?? Infinity) + EPS) invalid('Transition duration exceeds its clips')
  const previous = track.transitions.find(transition => transition.clipAId === first.id && transition.clipBId === second?.id
    && (second || (transition.edge ?? 'out') === (edge ?? 'out')))
  const transitionId = operation.transitionId === undefined ? previous?.id ?? newId() : referenceId(operation.transitionId, 'transitionId')
  if (project.timeline.tracks.some(track => track.transitions.some(transition => transition.id === transitionId && transition !== previous))) invalid('transitionId is already in use')
  const transition: Transition = { id: transitionId, clipAId: first.id, ...(second ? { clipBId: second.id } : { edge: edge ?? 'out' }), type, duration, params: getDefaultTransitionParams(type) }
  await draft.action('transition/set', { transition })
  return { transitionId, trackId: track.id, clipId: first.id, transition: { type, durationSec: duration } }
}

export async function removeTransition(draft: NativeDraft, operation: Fields) {
  const clipId = operation.clipAId ?? operation.clipId
  const matches = draft.project.timeline.tracks.flatMap(track => track.transitions
    .filter(transition => operation.transitionId !== undefined ? transition.id === operation.transitionId
      : transition.clipAId === clipId && (operation.edge === undefined || (transition.edge ?? 'out') === operation.edge))
    .map(transition => ({ track, transition })))
  if (matches.length !== 1) invalid('Choose a single transitionId')
  const { track, transition } = matches[0]
  requireTrack(draft.project, track.id)
  await draft.action('transition/remove', { transitionId: transition.id })
  return { transitionId: transition.id, trackId: track.id }
}

const SEQUENCE_ASPECT_PRESETS = {
  '16:9': [1920, 1080],
  '9:16': [1080, 1920],
  '1:1': [1080, 1080],
  '4:5': [1080, 1350],
  '21:9': [2560, 1080],
} as const

function evenDimension(value: unknown, label: string): number {
  const num = number(value, label, 16, 7680)
  if (!Number.isInteger(num) || num % 2 !== 0) {
    invalid(`${label} must be an even integer between 16 and 7680`)
  }
  return num
}

export async function freezeFrame(draft: NativeDraft, operation: Fields) {
  const beforeProject = draft.project
  const item = requireItem(beforeProject, operation.clipId)
  if (item.kind !== 'media' || !getTimelineItemCapabilities(item).visual) {
    invalid('Choose a visual media clip')
  }
  const clip = item.item
  const { id, trackId } = item
  const track = requireTrack(beforeProject, trackId)
  const clear = boolean(operation.clear, 'clear') === true

  let updatedClip: Clip
  let freezeFrameId: string | undefined
  if (clear) {
    const { freezeFrames: _priorFreeze, ...rest } = clip
    const nextDuration = computeClipEffectiveDuration(rest)
    const ratio = clip.duration > 0 ? nextDuration / clip.duration : 1
    const keyframes = clip.keyframes.length > 0 && Number.isFinite(ratio) && ratio > 0
      ? clip.keyframes.map(kf => ({ ...kf, time: Math.min(nextDuration, Math.max(0, kf.time * ratio)) }))
      : clip.keyframes
    updatedClip = { ...rest, duration: nextDuration, keyframes }
  } else {
    const atRaw = seconds(operation, 'atSec', 'atMs') ?? seconds(operation, 'offsetSec', 'offsetMs')
    const timelineSec = seconds(operation, 'timelineSec', 'timelineMs')
    if (atRaw !== undefined && timelineSec !== undefined) {
      invalid('Specify either atSec or timelineSec, not both')
    }
    const localAt = atRaw !== undefined ? atRaw : timelineSec !== undefined ? timelineSec - clip.startTime : clip.duration / 2
    if (!Number.isFinite(localAt) || localAt < -EPS || localAt > clip.duration + EPS) {
      invalid('Freeze position must lie within the clip duration')
    }
    const clampedAt = Math.min(clip.duration, Math.max(0, localAt))
    if ((clip.freezeFrames ?? []).some(ff => clampedAt > ff.startTime + EPS && clampedAt < ff.startTime + ff.duration - EPS)) {
      invalid('Cannot insert a freeze frame inside an existing freeze hold')
    }
    const holdDuration = seconds(operation, 'durationSec', 'durationMs') ?? 1
    if (!Number.isFinite(holdDuration) || holdDuration < 0.05 || holdDuration > 60) {
      invalid('durationSec must be between 0.05 and 60')
    }
    const engine = new SpeedEngine()
    hydrateClipSpeed(engine, clip)
    const sourceSpan = Math.max(0, clip.outPoint - clip.inPoint)
    const localSource = engine.getSourceTimeAtPlaybackTime(id, clampedAt)
    const sourceTime = Math.min(sourceSpan, Math.max(0, localSource))
    const newFreeze: FreezeFrame = {
      id: newId(),
      clipId: id,
      sourceTime,
      startTime: clampedAt,
      duration: holdDuration,
    }
    freezeFrameId = newFreeze.id
    const shiftedExisting = (clip.freezeFrames ?? []).map((ff) => (
      ff.startTime >= clampedAt - EPS ? { ...ff, startTime: ff.startTime + holdDuration } : ff
    ))
    const nextFreezeFrames = [...shiftedExisting, newFreeze].sort((a, b) => a.startTime - b.startTime)
    const withFreeze: Clip = { ...clip, freezeFrames: nextFreezeFrames }
    const nextDuration = computeClipEffectiveDuration(withFreeze)
    const ratio = clip.duration > 0 ? nextDuration / clip.duration : 1
    const keyframes = clip.keyframes.length > 0 && Number.isFinite(ratio) && ratio > 0
      ? clip.keyframes.map(kf => ({ ...kf, time: Math.min(nextDuration, Math.max(0, kf.time * ratio)) }))
      : clip.keyframes
    updatedClip = { ...withFreeze, duration: nextDuration, keyframes }
  }

  const initial: Project = {
    ...beforeProject,
    timeline: {
      ...beforeProject.timeline,
      tracks: beforeProject.timeline.tracks.map((candidate) => (
        candidate.id === trackId
          ? { ...candidate, clips: candidate.clips.map(candidateClip => candidateClip.id === id ? updatedClip : candidateClip) }
          : candidate
      )),
    },
  }
  requirePlacement(initial, trackId, clip.startTime, updatedClip.duration, [id])
  draft.plan({
    label: clear ? 'Clear freeze frames' : 'Insert freeze frame',
    delta: 0,
    edits: [{
      kind: 'media',
      id,
      trackId,
      index: track.clips.indexOf(clip),
      before: clip,
      after: updatedClip,
    }],
  })
  draft.replace(preserveTransitions(draft.project, beforeProject))
  return {
    clipId: id,
    ...(freezeFrameId ? { freezeFrameId } : {}),
    freezeFrameCount: updatedClip.freezeFrames?.length ?? 0,
    durationSec: updatedClip.duration,
    cleared: clear,
  }
}

export async function reverseClip(draft: NativeDraft, operation: Fields) {
  const { item: clip, id } = requireMediaClip(draft.project, operation.clipId)
  const explicit = boolean(operation.reversed, 'reversed')
  const reversed = explicit === undefined ? !clip.reversed : explicit
  await draft.action('clip/setReverse', { clipId: id, reversed })
  return { clipId: id, reversed }
}

export async function detachAudio(draft: NativeDraft, operation: Fields) {
  const { item: clip, id, trackId } = requireMediaClip(draft.project, operation.clipId)
  const sourceTrack = requireTrack(draft.project, trackId)
  const media = draft.project.mediaLibrary.items.find(item => item.id === clip.mediaId)
  if (
    sourceTrack.type === 'audio'
    || !media
    || media.type !== 'video'
    || media.metadata.hasAudio === false
    || (media.metadata.hasAudio === undefined && media.metadata.channels === 0)
  ) {
    invalid('Choose a video clip with an audio stream')
  }
  const splitSourceId = clip.metadata?.splitSourceClipId ?? id
  if (draft.project.timeline.tracks.some((candidate) => candidate.clips.some(
    (other) => (other.metadata?.separatedFromClipId === id || other.metadata?.separatedFromClipId === splitSourceId)
      && Math.abs(other.startTime - clip.startTime) < 0.01
      && Math.abs(other.inPoint - clip.inPoint) < 0.01,
  ))) {
    invalid('This clip already has detached audio')
  }
  const audioClipId = requireNewItemId(draft.project, operation.audioClipId)
  let audioTrackId: string
  if (operation.targetTrackId !== undefined) {
    const targetTrack = requireTrack(draft.project, operation.targetTrackId)
    if (targetTrack.type !== 'audio') invalid('targetTrackId must be an audio track')
    requirePlacement(draft.project, targetTrack.id, clip.startTime, clip.duration)
    audioTrackId = targetTrack.id
  } else {
    const reusableId = findFreeTrackId(draft.project, 'audio', clip.startTime, clip.duration)
    audioTrackId = reusableId ?? (await addTrack(draft, { trackType: 'audio' })).trackId
  }
  const audioTrack = requireTrack(draft.project, audioTrackId)
  const audioClip: Clip = {
    id: audioClipId,
    mediaId: clip.mediaId,
    trackId: audioTrackId,
    startTime: clip.startTime,
    duration: clip.duration,
    inPoint: clip.inPoint,
    outPoint: clip.outPoint,
    effects: [],
    audioEffects: structuredClone(clip.audioEffects),
    transform: { ...structuredClone(clip.transform), opacity: 0 },
    volume: clip.volume > 0 ? clip.volume : 1,
    keyframes: [],
    ...(clip.fade ? { fade: structuredClone(clip.fade) } : {}),
    ...(clip.speed !== undefined ? { speed: clip.speed } : {}),
    ...(clip.reversed !== undefined ? { reversed: clip.reversed } : {}),
    ...(clip.speedKeyframes ? { speedKeyframes: structuredClone(clip.speedKeyframes) } : {}),
    ...(clip.freezeFrames ? { freezeFrames: clip.freezeFrames.map((ff) => ({ ...ff, id: newId(), clipId: audioClipId })) } : {}),
    ...(clip.pitchCorrection !== undefined ? { pitchCorrection: clip.pitchCorrection } : {}),
    ...(clip.audioType ? { audioType: clip.audioType } : {}),
    ...(clip.audioTrackIndex !== undefined ? { audioTrackIndex: clip.audioTrackIndex } : {}),
    metadata: {
      ...clip.metadata,
      separatedFromClipId: id,
      sourceMonitorComponent: 'audio',
    },
  }
  draft.plan({
    label: 'Detach audio',
    delta: 0,
    edits: [{
      kind: 'media',
      id: audioClipId,
      trackId: audioTrackId,
      index: audioTrack.clips.length,
      before: null,
      after: audioClip,
    }],
  })
  await draft.action('audio/setVolume', { clipId: id, volume: 0 })
  draft.replace(draft.project)
  return {
    clipId: id,
    audioClipId,
    audioTrackId,
    startSec: clip.startTime,
    durationSec: clip.duration,
  }
}

export async function duplicateClip(draft: NativeDraft, operation: Fields) {
  const item = requireItem(draft.project, operation.clipId)
  if (item.kind !== 'media' && graphicInstanceOfClip(draft.project, item.id)) {
    throw new ClipDomainError('graphic-member-readonly', 'Duplicate graphic instances as graphics or ungroup first.')
  }
  if (item.kind !== 'media' && item.kind !== 'text' && item.kind !== 'shape' && item.kind !== 'svg') {
    invalid('Choose a media, text, shape, or svg clip')
  }
  const targetTrackId = operation.targetTrackId === undefined
    ? item.trackId
    : referenceId(operation.targetTrackId, 'targetTrackId')
  const targetTrack = requireTrack(draft.project, targetTrackId)
  if (item.kind === 'media') {
    const media = draft.project.mediaLibrary.items.find(candidate => candidate.id === item.item.mediaId)
    if (media && !mediaTrackAccepts(targetTrack, media)) invalid('Choose a compatible target track')
  } else if (targetTrack.type !== 'graphics' && !(item.kind === 'text' && targetTrack.type === 'text')) {
    invalid('Choose a compatible overlay track')
  }
  const newClipId = requireNewItemId(draft.project, operation.newClipId ?? operation.targetClipId)
  const duration = item.item.duration
  const explicitStart = seconds(operation, 'startSec', 'startTimeMs')
  let startTime: number
  if (explicitStart !== undefined) {
    requirePlacement(draft.project, targetTrack.id, explicitStart, duration)
    startTime = explicitStart
  } else {
    const sorted = [...getTrackItems(draft.project, targetTrack.id)].sort((a, b) => a.startTime - b.startTime)
    let candidate = item.item.startTime + duration
    for (const other of sorted) {
      if (other.id === item.id && targetTrack.id === item.trackId) continue
      if (other.startTime + other.duration <= candidate + EPS) continue
      if (other.startTime >= candidate + duration - EPS) break
      candidate = other.startTime + other.duration
    }
    requirePlacement(draft.project, targetTrack.id, candidate, duration)
    startTime = candidate
  }

  const cloned = structuredClone(item.item) as typeof item.item & { id: string; trackId: string; startTime: number; keyframes?: unknown[] }
  cloned.id = newClipId
  cloned.trackId = targetTrack.id
  cloned.startTime = startTime
  if (Array.isArray(cloned.keyframes)) {
    cloned.keyframes = cloned.keyframes.map((kf, idx) => ({ ...(kf as object), id: `${newClipId}-kf-${idx}` }))
  }
  if ('freezeFrames' in cloned && Array.isArray(cloned.freezeFrames)) {
    cloned.freezeFrames = cloned.freezeFrames.map((ff, idx) => ({ ...(ff as object), id: `${newClipId}-ff-${idx}`, clipId: newClipId }))
  }

  if (item.kind === 'media') {
    draft.plan({
      label: 'Duplicate clip',
      delta: 0,
      edits: [{
        kind: 'media',
        id: newClipId,
        trackId: targetTrack.id,
        index: targetTrack.clips.length,
        before: null,
        after: cloned as Clip,
      }],
    })
  } else {
    await draft.action(`${item.kind}/create`, { clip: cloned })
    draft.replace(draft.project)
  }

  return {
    sourceClipId: item.id,
    clipId: newClipId,
    trackId: targetTrack.id,
    startSec: startTime,
    durationSec: duration,
  }
}

export async function setSequence(draft: NativeDraft, operation: Fields) {
  const aspectPreset = operation.aspectPreset === undefined ? undefined : text(operation.aspectPreset, 'aspectPreset', 16)
  if (aspectPreset !== undefined && !Object.hasOwn(SEQUENCE_ASPECT_PRESETS, aspectPreset)) {
    invalid('aspectPreset must be 16:9, 9:16, 1:1, 4:5, or 21:9')
  }
  const hasExplicitWidth = operation.width !== undefined
  const hasExplicitHeight = operation.height !== undefined
  if (aspectPreset !== undefined && (hasExplicitWidth || hasExplicitHeight)) {
    invalid('Provide either aspectPreset or explicit width/height, not both')
  }
  const fpsRaw = operation.fps ?? operation.frameRate
  const frameRate = fpsRaw === undefined ? undefined : number(fpsRaw, 'fps', 1, 120)
  const bgModeRaw = operation.backgroundFillMode === undefined ? undefined : text(operation.backgroundFillMode, 'backgroundFillMode', 16)
  if (bgModeRaw !== undefined && bgModeRaw !== 'color' && bgModeRaw !== 'blur') {
    invalid('backgroundFillMode must be color or blur')
  }
  const backgroundColor = operation.backgroundColor === undefined ? undefined : cssColor(operation.backgroundColor, 'backgroundColor')
  if (
    aspectPreset === undefined && !hasExplicitWidth && !hasExplicitHeight
    && frameRate === undefined && bgModeRaw === undefined && backgroundColor === undefined
  ) {
    invalid('Provide at least one sequence setting or background update')
  }

  const presetDims = aspectPreset
    ? SEQUENCE_ASPECT_PRESETS[aspectPreset as keyof typeof SEQUENCE_ASPECT_PRESETS]
    : undefined
  const width = presetDims ? presetDims[0] : (hasExplicitWidth ? evenDimension(operation.width, 'width') : undefined)
  const height = presetDims ? presetDims[1] : (hasExplicitHeight ? evenDimension(operation.height, 'height') : undefined)

  if (width !== undefined || height !== undefined || frameRate !== undefined) {
    await draft.action('project/updateSettings', {
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(frameRate !== undefined ? { frameRate } : {}),
    })
  }
  if (bgModeRaw !== undefined || backgroundColor !== undefined) {
    const resolvedMode = bgModeRaw ?? draft.project.timeline.backgroundFillMode ?? (backgroundColor ? 'color' : undefined)
    await draft.action('project/setCanvasBackground', {
      ...(resolvedMode !== undefined ? { backgroundFillMode: resolvedMode } : {}),
      ...(backgroundColor !== undefined
        ? { layoutBackgroundColor: backgroundColor }
        : draft.project.timeline.layoutBackgroundColor !== undefined
          ? { layoutBackgroundColor: draft.project.timeline.layoutBackgroundColor }
          : {}),
    })
  }
  return {
    width: draft.project.settings.width,
    height: draft.project.settings.height,
    fps: draft.project.settings.frameRate,
    ...(draft.project.timeline.backgroundFillMode ? { backgroundFillMode: draft.project.timeline.backgroundFillMode } : {}),
    ...(draft.project.timeline.layoutBackgroundColor ? { backgroundColor: draft.project.timeline.layoutBackgroundColor } : {}),
  }
}

export async function setInOut(draft: NativeDraft, operation: Fields) {
  const clear = boolean(operation.clear, 'clear') === true
  if (clear) {
    const { inOut: _oldInOut, ...restTimeline } = draft.project.timeline
    draft.replace({ ...draft.project, timeline: restTimeline })
    return { inOut: null, cleared: true }
  }
  const hasIn = operation.inSec !== undefined || operation.inMs !== undefined
  const hasOut = operation.outSec !== undefined || operation.outMs !== undefined
  if (!hasIn && !hasOut) {
    invalid('Provide inSec, outSec, or clear: true')
  }
  const inSec = seconds(operation, 'inSec', 'inMs') ?? draft.project.timeline.inOut?.inSec ?? 0
  const outSec = seconds(operation, 'outSec', 'outMs') ?? draft.project.timeline.inOut?.outSec
  if (!Number.isFinite(inSec) || inSec < 0) invalid('inSec must be a non-negative finite number')
  if (outSec === undefined || !Number.isFinite(outSec) || !(outSec > inSec + EPS)) {
    invalid('outSec must be finite and greater than inSec')
  }
  const inOut = { inSec, outSec }
  draft.replace({
    ...draft.project,
    timeline: { ...draft.project.timeline, inOut },
  })
  return { inOut, cleared: false }
}
