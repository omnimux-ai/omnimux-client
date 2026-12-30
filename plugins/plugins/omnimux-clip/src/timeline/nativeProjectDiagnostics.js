import { finite, isReferenceId, items, mediaIsMissing, nativeClipsByTrack, safeText, sha256Digest } from './nativeProjectFields.js'

const TIME_EPSILON = 1e-9
const GAP_THRESHOLD_SEC = 0.08
const MAX_GUIDANCE_CANDIDATES = 10
const MAX_UNIMPORTED_UPSTREAMS = 20
const ACCEPTED_SOURCE_FIELDS = Object.freeze([
  'path',
  'canvasNodeId',
  'projectAssetId',
  'libraryAssetId',
  'inspirationId',
  'productId',
  'motionClipId',
])
const MIGRATION_MESSAGES = {
  'legacy-track-unmapped': 'A legacy track could not be mapped.',
  'legacy-clip-unmapped': 'A legacy clip could not be mapped.',
  'legacy-media-unmapped': 'A legacy media item could not be mapped.',
  'legacy-media-ambiguous': 'A legacy clip matched multiple source references.',
  'legacy-transition-unmapped': 'A legacy transition could not be mapped.',
}

function compoundIdOf(clip) {
  if (isReferenceId(clip.metadata?.compoundClipId)) return clip.metadata.compoundClipId
  return clip.mediaId?.startsWith('compound:') ? clip.mediaId.slice('compound:'.length) : undefined
}

function buildSafeSourceSelector(entry, item) {
  const suggestedNodeId = isReferenceId(entry?.suggestedSourceNodeId) ? entry.suggestedSourceNodeId : undefined
  if (suggestedNodeId) {
    const outputIndex = Number.isInteger(entry?.suggestedOutputIndex) && entry.suggestedOutputIndex >= 0
      ? entry.suggestedOutputIndex
      : 0
    return { canvasNodeId: suggestedNodeId, outputIndex }
  }
  const handle = entry?.canonicalHandle ?? item?.omnimuxSource?.handle
  if (!handle || typeof handle !== 'object') return undefined
  if (handle.scope === 'canvas-node' && isReferenceId(handle.nodeId)) {
    return {
      canvasNodeId: handle.nodeId,
      outputIndex: Number.isInteger(handle.outputIndex) && handle.outputIndex >= 0 ? handle.outputIndex : 0,
      ...(isReferenceId(handle.workspaceId) ? { workspaceId: handle.workspaceId } : {}),
    }
  }
  if (handle.scope === 'project-asset' && isReferenceId(handle.assetId)) {
    return {
      projectAssetId: handle.assetId,
      ...(isReferenceId(handle.workspaceId) ? { workspaceId: handle.workspaceId } : {}),
    }
  }
  if (handle.scope === 'library-file' && isReferenceId(handle.libraryAssetId)) {
    return {
      libraryAssetId: handle.libraryAssetId,
      ...(isReferenceId(handle.fileId) ? { fileId: handle.fileId } : {}),
    }
  }
  if (handle.scope === 'inspiration-media' && isReferenceId(handle.inspirationId)) {
    return {
      inspirationId: handle.inspirationId,
      ...(isReferenceId(handle.mediaKey) ? { mediaKey: handle.mediaKey } : {}),
    }
  }
  if (handle.scope === 'product-media' && isReferenceId(handle.productId)) {
    return {
      productId: handle.productId,
      ...(isReferenceId(handle.mediaId) ? { productMediaId: handle.mediaId } : {}),
    }
  }
  return undefined
}

function buildSafeCandidates(rawCandidates) {
  if (!Array.isArray(rawCandidates) || rawCandidates.length === 0) return []
  const out = []
  for (const candidate of rawCandidates) {
    if (out.length >= MAX_GUIDANCE_CANDIDATES) break
    if (!isReferenceId(candidate?.sourceNodeId)) continue
    const outputIndex = Number.isInteger(candidate.outputIndex) && candidate.outputIndex >= 0
      ? candidate.outputIndex
      : 0
    const durationSec = Number.isFinite(candidate.durationMs) && candidate.durationMs >= 0
      ? Number((candidate.durationMs / 1000).toFixed(3))
      : undefined
    out.push({
      sourceNodeId: candidate.sourceNodeId,
      outputIndex,
      ...(candidate.name ? { name: safeText(candidate.name, 160) } : {}),
      ...(candidate.materialType ? { materialType: safeText(candidate.materialType, 32) } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
    })
  }
  return out
}

function buildRelinkGuidance({ mediaId, reason, entry, item }) {
  const safeMediaId = isReferenceId(mediaId) ? mediaId : undefined
  const selector = buildSafeSourceSelector(entry, item)
  const makeSuggestedOp = (allowVersionUpdate = false) => (
    safeMediaId && selector
      ? {
          type: 'relink_media',
          mediaId: safeMediaId,
          source: selector,
          ...(allowVersionUpdate ? { allowVersionUpdate: true } : {}),
        }
      : undefined
  )

  if (reason === 'cache_miss_recoverable') {
    const suggestedOperation = makeSuggestedOp(false)
    return {
      action: 'reopen_or_relink',
      requiresAllowVersionUpdate: false,
      autoRecoverable: true,
      ...(suggestedOperation ? { suggestedOperation } : {}),
      nextStep: suggestedOperation
        ? 'Reopen the Clip editor to hydrate the verified source, or run suggestedOperation via clip_edit.'
        : 'Reopen the Clip editor or run clip_edit(relink_media) with the original verified source handle.',
    }
  }
  if (reason === 'legacy_unsigned_exact') {
    const suggestedOperation = makeSuggestedOp(false)
    return {
      action: 'relink_media',
      requiresAllowVersionUpdate: false,
      autoRecoverable: true,
      ...(suggestedOperation ? { suggestedOperation } : {}),
      nextStep: suggestedOperation
        ? 'Run suggestedOperation via clip_edit to attach the verified content digest and handle.'
        : 'Reopen the Clip editor to upgrade this legacy reference, or run clip_edit(relink_media) with its source selector.',
    }
  }
  if (reason === 'source_drifted') {
    const suggestedOperation = makeSuggestedOp(true)
    const expectedSha256 = sha256Digest(entry?.expectedSha256)
    const currentSha256 = sha256Digest(entry?.currentSha256)
    return {
      action: 'relink_media',
      requiresAllowVersionUpdate: true,
      autoRecoverable: false,
      ...(expectedSha256 ? { expectedSha256 } : {}),
      ...(currentSha256 ? { currentSha256 } : {}),
      ...(suggestedOperation ? { suggestedOperation } : {}),
      nextStep: suggestedOperation
        ? 'Source bytes changed. Confirm adopting the new version, then run suggestedOperation (allowVersionUpdate=true) via clip_edit.'
        : 'Source bytes changed. Confirm adopting the new version, then call clip_edit(relink_media) with allowVersionUpdate=true and a replacement source.',
    }
  }
  if (reason === 'legacy_ambiguous') {
    const candidates = buildSafeCandidates(entry?.candidates)
    return {
      action: 'choose_candidate_and_relink',
      requiresAllowVersionUpdate: false,
      autoRecoverable: false,
      ...(candidates.length > 0 ? { candidates } : {}),
      acceptedSourceFields: [...ACCEPTED_SOURCE_FIELDS],
      nextStep: candidates.length > 0
        ? 'Multiple or duration-mismatched canvas sources matched. Pick one candidate and call clip_edit(relink_media) with source: { canvasNodeId, outputIndex }.'
        : 'Multiple or duration-mismatched sources matched. Pick the intended source explicitly and call clip_edit(relink_media).',
    }
  }
  if (reason === 'missing_unlinked') {
    return {
      action: 'provide_replacement_source',
      requiresAllowVersionUpdate: true,
      autoRecoverable: false,
      acceptedSourceFields: [...ACCEPTED_SOURCE_FIELDS],
      nextStep: 'No matching Host or canvas source was found. Ask for a replacement source and call clip_edit(relink_media) with allowVersionUpdate=true.',
    }
  }
  const suggestedOperation = makeSuggestedOp(false)
  return {
    action: 'relink_media',
    requiresAllowVersionUpdate: false,
    autoRecoverable: false,
    ...(suggestedOperation ? { suggestedOperation } : {}),
    acceptedSourceFields: [...ACCEPTED_SOURCE_FIELDS],
    nextStep: 'Run clip_edit(relink_media) with a verified source selector, or provide a replacement file.',
  }
}

function summarizeUnimportedUpstreams(rawUpstreams) {
  if (!Array.isArray(rawUpstreams) || rawUpstreams.length === 0) return []
  const out = []
  for (const source of rawUpstreams) {
    if (out.length >= MAX_UNIMPORTED_UPSTREAMS) break
    if (!isReferenceId(source?.sourceNodeId)) continue
    const outputIndex = Number.isInteger(source.outputIndex) && source.outputIndex >= 0 ? source.outputIndex : 0
    const durationSec = Number.isFinite(source.durationMs) && source.durationMs >= 0
      ? Number((source.durationMs / 1000).toFixed(3))
      : undefined
    out.push({
      sourceNodeId: source.sourceNodeId,
      outputIndex,
      ...(source.name ? { name: safeText(source.name, 160) } : {}),
      ...(source.materialType ? { materialType: safeText(source.materialType, 32) } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
    })
  }
  return out
}

function collectAffectedClipIds(project) {
  const byTrack = nativeClipsByTrack(project)
  const map = new Map()
  for (const track of project?.timeline?.tracks ?? []) {
    for (const { clip, kind } of byTrack.get(track.id) ?? []) {
      if (kind !== 'media' || !clip.mediaId || compoundIdOf(clip)) continue
      if (!isReferenceId(clip.id)) continue
      let list = map.get(clip.mediaId)
      if (!list) {
        list = []
        map.set(clip.mediaId, list)
      }
      if (!list.includes(clip.id)) list.push(clip.id)
    }
  }
  return map
}

function mediaMetadataForIssue(mediaItem, affectedMap, mediaId) {
  const mediaName = mediaItem?.name ? safeText(mediaItem.name, 160) : undefined
  const mediaType = mediaItem?.type ? safeText(mediaItem.type, 32) : undefined
  const affectedClipIds = mediaId ? affectedMap.get(mediaId) : undefined
  return {
    ...(mediaName ? { mediaName } : {}),
    ...(mediaType ? { mediaType } : {}),
    ...(affectedClipIds?.length ? { affectedClipIds: [...affectedClipIds] } : {}),
  }
}

/** Diagnose stored timing and reference state using project data alone. */
export function diagnoseNativeProject(envelope) {
  const { projectId, project, revision } = envelope
  const { timeline, mediaLibrary } = project
  const byTrack = nativeClipsByTrack(project)
  const media = new Map(mediaLibrary.items.map((item) => [item.id, item]))
  const affectedMap = collectAffectedClipIds(project)
  const compounds = new Set([...items(project.sequences), ...items(project.compoundClips)].map((item) => item.id))
  const referencedMedia = new Set()
  const visualIntervals = []
  const issues = []
  for (const track of timeline.tracks) {
    let furthest
    for (const { clip, kind } of byTrack.get(track.id)) {
      const ids = { trackId: track.id, clipId: clip.id }
      const start = clip.startTime
      const end = start + clip.duration
      if (start < -TIME_EPSILON || clip.duration <= 0 || end > timeline.duration + TIME_EPSILON) {
        issues.push({ code: 'clip_out_of_bounds', message: 'Clip is outside the timeline bounds.', scope: 'timeline', ...ids, fromSec: start, toSec: end })
      }
      if (furthest && clip.duration > 0 && start + TIME_EPSILON < furthest.end) {
        issues.push({ code: 'clip_overlap', message: 'Clips overlap on the same track.', ...ids, otherClipId: furthest.id, fromSec: start, toSec: Math.min(end, furthest.end) })
      }
      if (clip.duration > 0 && (!furthest || end > furthest.end)) furthest = { id: clip.id, end }
      if (kind !== 'media') continue

      const compoundId = compoundIdOf(clip)
      const source = media.get(clip.mediaId)
      if (!compoundId && clip.mediaId) referencedMedia.add(clip.mediaId)
      if (compoundId ? !compounds.has(compoundId) : mediaIsMissing(source)) {
        const mediaId = isReferenceId(clip.mediaId) ? clip.mediaId : undefined
        const guidance = mediaId && !compoundId ? buildRelinkGuidance({ mediaId, item: source }) : undefined
        issues.push({
          code: 'media_missing',
          message: 'Clip source is unavailable.',
          ...ids,
          ...(mediaId ? { mediaId } : {}),
          ...(!compoundId ? mediaMetadataForIssue(source, affectedMap, mediaId) : {}),
          ...(guidance ? { relinkGuidance: guidance } : {}),
        })
      }
      const inPoint = finite(clip.inPoint, 0)
      const outPoint = finite(clip.outPoint, inPoint)
      const duration = source?.metadata?.duration
      if (inPoint < -TIME_EPSILON || outPoint + TIME_EPSILON < inPoint
        || (source?.type !== 'image' && duration > 0 && outPoint > duration + TIME_EPSILON)) {
        issues.push({ code: 'clip_out_of_bounds', message: 'Trim is outside the source bounds.', scope: 'source', ...ids, fromSec: inPoint, toSec: outPoint })
      }
      const visual = source ? source.type === 'image' || (source.type === 'video' && source.metadata?.hasVideo !== false)
        : track.type === 'video' || track.type === 'image'
      if (!track.hidden && visual && end > 0 && start < timeline.duration && clip.duration > 0) {
        visualIntervals.push({ start: Math.max(0, start), end: Math.min(timeline.duration, end) })
      }
    }
  }
  for (const item of media.values()) {
    if (mediaIsMissing(item) && !referencedMedia.has(item.id)) {
      const mediaId = isReferenceId(item.id) ? item.id : undefined
      issues.push({
        code: 'media_missing',
        message: 'Media source is unavailable.',
        mediaId: item.id,
        ...mediaMetadataForIssue(item, affectedMap, mediaId),
        ...(mediaId ? { relinkGuidance: buildRelinkGuidance({ mediaId, item }) } : {}),
      })
    }
  }
  if (visualIntervals.length > 0) {
    let end = 0
    function addGap(start) {
      if (start - end + TIME_EPSILON >= GAP_THRESHOLD_SEC) {
        issues.push({ code: 'timeline_gap', message: 'No visible video covers this interval.', fromSec: end, toSec: start })
      }
    }
    for (const interval of visualIntervals.sort((a, b) => a.start - b.start)) {
      addGap(interval.start)
      end = Math.max(end, interval.end)
    }
    addGap(timeline.duration)
  }
  for (const issue of items(project.migrationIssues)) {
    if (!Object.hasOwn(MIGRATION_MESSAGES, issue?.code)) continue
    issues.push({
      code: issue.code,
      message: MIGRATION_MESSAGES[issue.code],
      ...(isReferenceId(issue.trackId) ? { trackId: issue.trackId } : {}),
      ...(isReferenceId(issue.clipId) ? { clipId: issue.clipId } : {}),
      ...(isReferenceId(issue.mediaId) ? { mediaId: issue.mediaId } : {}),
    })
  }
  return { projectId, revision, ok: issues.length === 0, issueCount: issues.length, issues }
}

const RECONCILE_ISSUE_MESSAGES = {
  legacy_unsigned_exact: 'Media item has no content digest but matches a unique connected canvas source and can be upgraded.',
  source_drifted: 'Media source content changed since it was imported. Relink with allowVersionUpdate=true to adopt the latest version.',
  legacy_ambiguous: 'Media item matched multiple or duration-mismatched canvas sources and requires explicit relinking.',
  missing_unlinked: 'Media file is missing on Host and has no matching connected canvas source.',
}

function diagnosticMetaForReconcile(entry, item) {
  if (!entry) return undefined
  const state = entry.reconcileState
  const scope = entry.canonicalHandle?.scope
  const suggested = isReferenceId(entry.suggestedSourceNodeId) ? entry.suggestedSourceNodeId : undefined
  const suggestedOutputIndex = suggested && Number.isInteger(entry.suggestedOutputIndex) && entry.suggestedOutputIndex >= 0
    ? entry.suggestedOutputIndex
    : undefined
  const reason = state === 'online_exact'
    ? 'cache_miss_recoverable'
    : state === 'legacy_unsigned_exact'
      ? 'legacy_unsigned_exact'
      : state === 'source_drifted'
        ? 'source_drifted'
        : state === 'legacy_ambiguous'
          ? 'legacy_ambiguous'
          : 'missing_unlinked'
  const recoverable = state === 'online_exact' || state === 'legacy_unsigned_exact' || state === 'source_drifted'
  return {
    reason,
    recoverable,
    ...(suggested ? { suggestedSourceNodeId: suggested } : {}),
    ...(suggestedOutputIndex !== undefined ? { suggestedOutputIndex } : {}),
    ...(scope ? { scope } : {}),
    relinkGuidance: buildRelinkGuidance({ mediaId: entry.mediaId, reason, entry, item }),
  }
}

/**
 * Enrich static `diagnoseNativeProject` output with Host-verified reconcile reasons
 * and structured relink guidance. Produces zero host absolute paths; surfaces drifted
 * or missing Host media even when the saved project JSON predates the disk change.
 */
export function enrichDiagnosticsWithReconcile(report, reconcileReport, envelope) {
  if (!reconcileReport || !Array.isArray(reconcileReport.items)) return report
  const byMediaId = new Map(reconcileReport.items.map((entry) => [entry.mediaId, entry]))
  const mediaById = new Map((envelope?.project?.mediaLibrary?.items ?? []).map((item) => [item.id, item]))
  const affectedMap = envelope?.project ? collectAffectedClipIds(envelope.project) : new Map()
  const coveredMediaIds = new Set()
  const issues = report.issues.map((issue) => {
    if (issue.code !== 'media_missing' || !issue.mediaId) return issue
    const entry = byMediaId.get(issue.mediaId)
    if (!entry) return issue
    coveredMediaIds.add(issue.mediaId)
    const item = mediaById.get(issue.mediaId)
    return {
      ...issue,
      ...mediaMetadataForIssue(item, affectedMap, issue.mediaId),
      ...diagnosticMetaForReconcile(entry, item),
    }
  })
  for (const entry of reconcileReport.items) {
    if (coveredMediaIds.has(entry.mediaId)) continue
    if (entry.reconcileState === 'online_exact') continue
    const item = mediaById.get(entry.mediaId)
    issues.push({
      code: 'media_missing',
      message: RECONCILE_ISSUE_MESSAGES[entry.reconcileState] ?? 'Media source is unavailable.',
      mediaId: entry.mediaId,
      ...mediaMetadataForIssue(item ?? { name: entry.name, type: entry.type }, affectedMap, entry.mediaId),
      ...diagnosticMetaForReconcile(entry, item),
    })
  }
  const missingByMedia = new Map()
  for (const issue of issues) {
    if (issue.code === 'media_missing' && issue.mediaId && !missingByMedia.has(issue.mediaId)) {
      missingByMedia.set(issue.mediaId, issue)
    }
  }
  let recoverableCount = 0
  let driftedCount = 0
  let ambiguousCount = 0
  let unlinkedCount = 0
  let otherMissingCount = 0
  for (const issue of missingByMedia.values()) {
    if (issue.reason === 'cache_miss_recoverable' || issue.reason === 'legacy_unsigned_exact') recoverableCount += 1
    else if (issue.reason === 'source_drifted') driftedCount += 1
    else if (issue.reason === 'legacy_ambiguous') ambiguousCount += 1
    else if (issue.reason === 'missing_unlinked') unlinkedCount += 1
    else otherMissingCount += 1
  }
  const unimportedUpstreams = summarizeUnimportedUpstreams(reconcileReport.unimportedUpstreams)
  return {
    ...report,
    ok: issues.length === 0,
    issueCount: issues.length,
    issues,
    relinkSummary: {
      missingMediaCount: missingByMedia.size,
      recoverableCount,
      driftedCount,
      ambiguousCount,
      unlinkedCount,
      ...(otherMissingCount > 0 ? { otherMissingCount } : {}),
      unimportedUpstreamCount: unimportedUpstreams.length,
    },
    ...(unimportedUpstreams.length > 0 ? { unimportedUpstreams } : {}),
  }
}
