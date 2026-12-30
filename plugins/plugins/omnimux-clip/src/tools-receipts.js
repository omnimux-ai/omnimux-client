import { ClipDomainError, isClipRevision, isClipToken } from './errors.js'
import { readCanvasBinding } from './live/command-broker.js'
import { assertProjectId } from './paths.js'
import { projectEditResult, readFields } from './timeline/editProjection.js'
import { isRecord, isReferenceId, safeText, sourceProjection } from './timeline/nativeProjectFields.js'
import { isValidDraftId, sanitizeDraftSummary } from './timeline/shadowDraft.js'

export function targetFor({ projectId, windowInstanceId, workspaceId, nodeId }) {
  if (windowInstanceId !== undefined && !isClipToken(windowInstanceId)) throw ClipDomainError.invalidJson('Invalid windowInstanceId.')
  if (projectId !== undefined) assertProjectId(projectId)
  const binding = workspaceId !== undefined || nodeId !== undefined
    ? readCanvasBinding(projectId, { workspaceId, nodeId, projectId }) : undefined
  return { projectId, windowInstanceId, binding }
}

export function sessionOf(exec) {
  return exec?.agent?.session?.id != null ? exec.agent.session : exec?.session
}

const TRACK_FIELDS = 'id index zIndex name type locked syncLock hidden muted solo soloSafe gainDb clipCount'
const CLIP_FIELDS = 'id name trackId trackIndex trackType kind coordinateSpace startSec endSec durationSec mediaId mediaType sourceInSec sourceOutSec speed reversed freezeFrameCount speedKeyframeCount pitchCorrection volume voiceIsolation lookPresetId solidColor audioType text graphicInstanceId keyframeCount textAnimationPreset hasEffects hasColorGrading'
const LAYER_FIELDS = 'stackIndex id name kind trackId trackIndex zIndex startSec endSec durationSec opacity coordinateSpace mediaType solidColor text'
const STYLE_FIELDS = 'fontFamily fontSize fontWeight color backgroundColor strokeColor strokeWidth textAlign position highlightColor upcomingColor shadowColor shadowBlur boxPaddingX boxPaddingY boxRadius safeMargin'

export function readTransformProjection(raw) {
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

export function readItems(rows, keys, withStyle = false) {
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

export function validateAnalyze(result, command) {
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

export function validateRead(result, command) {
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
  const snapshot = { ...readFields(result, 'title trackOrder durationSec fps width height aspectRatio backgroundFillMode backgroundColor playheadSec isPlaying trackCount clipCount mediaCount missingMediaCount subtitleCount markerCount graphicInstanceCount'),
    view, revision, revisionEpoch, mode: command.mode, selectedClips: readItems(result.selectedClips, 'id name trackId startSec endSec').slice(0, 3) }
  if (Number.isFinite(result.atSec)) snapshot.atSec = result.atSec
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
      ...(Number.isSafeInteger(result.draft.expiresAt) && result.draft.expiresAt >= 0
        ? { expiresAt: result.draft.expiresAt }
        : {}),
    }
  }
  if (view === 'summary') return snapshot
  if (view === 'tracks') return { ...snapshot, tracks: readItems(result.tracks, TRACK_FIELDS) }
  if (view === 'layers') {
    if (result.layerOrder !== 'front-to-back'
      || !Number.isInteger(result.hiddenLayerCount) || result.hiddenLayerCount < 0
      || !Array.isArray(result.layers)) {
      throw new ClipDomainError('INVALID_RECEIPT', 'The editor did not return a valid layers projection.')
    }
    return {
      ...snapshot,
      atSec: Number.isFinite(result.atSec) ? result.atSec : snapshot.playheadSec,
      layerOrder: result.layerOrder,
      hiddenLayerCount: result.hiddenLayerCount,
      layers: readItems(result.layers, LAYER_FIELDS, true),
    }
  }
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

export function validateView(result, command) {
  const { action, durationSec, playheadSec, isPlaying, selectedClipIds, revision } = result
  if (result.projectId !== command.projectId || action !== command.args.action || !isClipRevision(revision)
    || !Number.isFinite(durationSec) || durationSec < 0 || !Number.isFinite(playheadSec) || playheadSec < 0
    || typeof isPlaying !== 'boolean' || !Array.isArray(selectedClipIds) || !selectedClipIds.every(isReferenceId)) {
    throw new ClipDomainError('INVALID_RECEIPT', 'The editor did not return the requested native playback state.')
  }
  return { action, durationSec, playheadSec, isPlaying, selectedClipIds, revision }
}

export function validateEdit(result, command) {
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

export function exportResult(jobs, id) {
  const job = jobs.get(id)
  if (job.status === 'awaiting-upload' || (job.binding && job.status === 'file-saved')) return null
  if (!job.fileSaved) {
    throw new ClipDomainError(job.error?.code ?? 'export-upload-failed', job.error?.message ?? 'The Clip export has no verified MP4.',
      { requestId: job.requestId, exportJobId: job.exportJobId })
  }
  const { output: { durationMs, ...output }, ...result } = job
  return { ...result, output: { ...output, durationSec: durationMs / 1000 } }
}
