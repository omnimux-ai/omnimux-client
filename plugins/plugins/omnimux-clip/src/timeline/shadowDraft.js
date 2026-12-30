import { ClipDomainError } from '../errors.js'

export const SHADOW_DRAFT_ACTIONS = Object.freeze(['stage', 'inspect', 'commit', 'discard'])
export const DEFAULT_SHADOW_DRAFT_TTL_MS = 2 * 60 * 60_000
export const PERSISTENT_SHADOW_DRAFT_TTL_MS = 24 * 60 * 60_000
export const DEFAULT_SHADOW_DRAFT_MAX = 8
export const DEFAULT_PERSISTENT_SHADOW_DRAFT_MAX_PER_PROJECT = 8

const SHADOW_DRAFT_ACTION_SET = new Set(SHADOW_DRAFT_ACTIONS)
const DRAFT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const OVERLAY_FIELDS = ['textClips', 'shapeClips', 'svgClips', 'stickerClips']
export const SHADOW_DRAFT_TRANSIENT_KEYS = new Set([
  'blob',
  'fileHandle',
  'thumbnailUrl',
  'waveformData',
  'filmstripThumbnails',
  'imageElement',
  'videoElement',
  'audioBuffer',
])
const RUNTIME_TRANSIENT_KEYS = SHADOW_DRAFT_TRANSIENT_KEYS
const TOP_LEVEL_TRANSIENT_KEYS = new Set(['modifiedAt', 'createdAt'])
const SAFE_ENTITY_ID_RE = /^[A-Za-z0-9._:-]{1,256}$/
const SAFE_DIFF_ID_RE = /^[A-Za-z0-9._:-]{1,256}(?:#[0-9]+)?$/

/**
 * Validate a shadow draft identifier.
 * @param {unknown} value
 * @returns {value is string}
 */
export function isValidDraftId(value) {
  return typeof value === 'string' && DRAFT_ID_RE.test(value) && !value.includes('..')
}

/**
 * Validate `args.draft` and its consistency with `operations` / `validateOnly`.
 * Returns `null` when `draft` is omitted, or `{ action, draftId? }`.
 *
 * @param {unknown} draft
 * @param {{ operations?: unknown, validateOnly?: boolean }} [context]
 */
export function validateDraftOption(draft, { operations, validateOnly = false } = {}) {
  if (draft === undefined) {
    if (!Array.isArray(operations) || operations.length === 0) {
      throw ClipDomainError.invalidJson('clip_edit.operations must be a non-empty array')
    }
    return null
  }
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
    throw ClipDomainError.invalidJson('draft must be an object with an action.')
  }
  for (const key of Object.keys(draft)) {
    if (key !== 'action' && key !== 'draftId') {
      throw ClipDomainError.invalidJson(`draft.${key} is unsupported.`)
    }
  }
  const { action } = draft
  if (typeof action !== 'string' || !SHADOW_DRAFT_ACTION_SET.has(action)) {
    throw ClipDomainError.invalidJson('draft.action must be stage, inspect, commit, or discard.')
  }

  let draftId
  if (draft.draftId !== undefined) {
    if (!isValidDraftId(draft.draftId)) {
      throw ClipDomainError.invalidJson('draft.draftId must be a valid draft identifier.')
    }
    draftId = draft.draftId
  }

  const hasOperationsArray = Array.isArray(operations)
  if (operations !== undefined && !hasOperationsArray) {
    throw ClipDomainError.invalidJson('operations must be an array.')
  }
  if (hasOperationsArray && operations.length > 100) {
    throw ClipDomainError.invalidJson('operations cannot exceed 100 items.')
  }

  if (action === 'stage') {
    if (!hasOperationsArray || operations.length === 0) {
      throw ClipDomainError.invalidJson('draft.action="stage" requires a non-empty operations array.')
    }
  } else if (action === 'inspect' || action === 'discard') {
    if (!draftId) {
      throw ClipDomainError.invalidJson(`draft.action="${action}" requires draft.draftId.`)
    }
    if (hasOperationsArray && operations.length > 0) {
      throw ClipDomainError.invalidJson(`draft.action="${action}" does not accept operations.`)
    }
    if (validateOnly) {
      throw ClipDomainError.invalidJson(`draft.action="${action}" does not support validateOnly.`)
    }
  } else if (action === 'commit') {
    if (!draftId) {
      throw ClipDomainError.invalidJson('draft.action="commit" requires draft.draftId.')
    }
  }

  return draftId ? { action, draftId } : { action }
}

function canonicalValue(value, key = '', depth = 0) {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') return Number.isFinite(value) ? Object.is(value, -0) ? 0 : value : null
  if (typeof Blob !== 'undefined' && value instanceof Blob) return null
  if (typeof ArrayBuffer !== 'undefined' && (value instanceof ArrayBuffer || ArrayBuffer.isView(value))) return null
  if (Array.isArray(value)) {
    return value.map((item) => canonicalValue(item, '', depth + 1))
  }
  if (typeof value === 'object') {
    const out = Object.create(null)
    const keys = Object.keys(value).sort()
    for (const childKey of keys) {
      if (RUNTIME_TRANSIENT_KEYS.has(childKey)) continue
      if (depth === 0 && TOP_LEVEL_TRANSIENT_KEYS.has(childKey)) continue
      const child = value[childKey]
      if (child === undefined || typeof child === 'function' || typeof child === 'symbol') continue
      out[childKey] = canonicalValue(child, childKey, depth + 1)
    }
    return out
  }
  return null
}

function canonicalString(value) {
  return JSON.stringify(canonicalValue(value))
}

function normalizeProjectForCompare(project) {
  const raw = project && typeof project === 'object' ? project : {}
  const timeline = raw.timeline && typeof raw.timeline === 'object' ? raw.timeline : {}
  const mediaLibrary = raw.mediaLibrary && typeof raw.mediaLibrary === 'object' ? raw.mediaLibrary : {}
  const tracks = (Array.isArray(timeline.tracks) ? timeline.tracks : []).map((track) => ({
    ...track,
    clips: Array.isArray(track?.clips) ? track.clips : [],
    transitions: Array.isArray(track?.transitions) ? track.transitions : [],
  }))
  const normalized = canonicalValue({
    id: raw.id ?? '',
    name: raw.name ?? '',
    settings: raw.settings ?? null,
    timeline: {
      tracks,
      subtitles: Array.isArray(timeline.subtitles) ? timeline.subtitles : [],
      markers: Array.isArray(timeline.markers) ? timeline.markers : [],
      inOut: timeline.inOut ?? null,
    },
    textClips: Array.isArray(raw.textClips) ? raw.textClips : [],
    shapeClips: Array.isArray(raw.shapeClips) ? raw.shapeClips : [],
    svgClips: Array.isArray(raw.svgClips) ? raw.svgClips : [],
    stickerClips: Array.isArray(raw.stickerClips) ? raw.stickerClips : [],
    graphicInstances: Array.isArray(raw.graphicInstances) ? raw.graphicInstances : [],
    mediaLibrary: {
      ...mediaLibrary,
      items: Array.isArray(mediaLibrary.items) ? mediaLibrary.items : [],
    },
  }, '', 0)

  // Preserve any extra project-level properties not explicitly stripped (excluding derived duration & transient timestamps).
  const extraKeys = Object.keys(raw).filter((k) => (
    !TOP_LEVEL_TRANSIENT_KEYS.has(k)
    && k !== 'id' && k !== 'name' && k !== 'settings' && k !== 'timeline'
    && k !== 'mediaLibrary' && k !== 'graphicInstances' && !OVERLAY_FIELDS.includes(k)
  )).sort()
  for (const key of extraKeys) {
    if (raw[key] !== undefined && typeof raw[key] !== 'function') {
      normalized[key] = canonicalValue(raw[key], key, 1)
    }
  }
  const timelineExtraKeys = Object.keys(timeline).filter((k) => (
    k !== 'duration' && k !== 'tracks' && k !== 'subtitles' && k !== 'markers' && k !== 'inOut'
  )).sort()
  for (const key of timelineExtraKeys) {
    if (timeline[key] !== undefined && typeof timeline[key] !== 'function') {
      normalized.timeline[key] = canonicalValue(timeline[key], key, 2)
    }
  }
  return JSON.stringify(normalized)
}

function roundSec(value) {
  return Number.isFinite(value) ? Number(Math.max(0, value).toFixed(6)) : 0
}

function computeTimelineExtentSec(project) {
  if (!project || typeof project !== 'object') return 0
  let maxEnd = 0
  const timeline = project.timeline && typeof project.timeline === 'object' ? project.timeline : {}
  for (const track of Array.isArray(timeline.tracks) ? timeline.tracks : []) {
    for (const clip of Array.isArray(track?.clips) ? track.clips : []) {
      const start = Number.isFinite(clip?.startTime) ? clip.startTime : 0
      const duration = Number.isFinite(clip?.duration) ? clip.duration : 0
      if (start + duration > maxEnd) maxEnd = start + duration
    }
  }
  for (const field of OVERLAY_FIELDS) {
    const items = Object.hasOwn(project, field) ? project[field] : undefined
    for (const item of Array.isArray(items) ? items : []) {
      const start = Number.isFinite(item?.startTime) ? item.startTime : 0
      const duration = Number.isFinite(item?.duration) ? item.duration : 0
      if (start + duration > maxEnd) maxEnd = start + duration
    }
  }
  for (const sub of Array.isArray(timeline.subtitles) ? timeline.subtitles : []) {
    const end = Number.isFinite(sub?.endTime)
      ? sub.endTime
      : (Number.isFinite(sub?.startTime) && Number.isFinite(sub?.duration) ? sub.startTime + sub.duration : 0)
    if (end > maxEnd) maxEnd = end
  }
  for (const inst of Array.isArray(project.graphicInstances) ? project.graphicInstances : []) {
    const start = Number.isFinite(inst?.startTime) ? inst.startTime : 0
    const duration = Number.isFinite(inst?.duration) ? inst.duration : 0
    if (start + duration > maxEnd) maxEnd = start + duration
  }
  return roundSec(maxEnd)
}

function safeId(value) {
  return typeof value === 'string' && SAFE_ENTITY_ID_RE.test(value) ? value : null
}

function setMapEntry(map, id, payload) {
  const cleanId = safeId(id)
  if (!cleanId) return
  if (!map.has(cleanId)) {
    map.set(cleanId, canonicalString(payload))
    return
  }
  // Handle duplicate-id edge cases deterministically without overwriting prior snapshot.
  let suffix = 2
  while (map.has(`${cleanId}#${suffix}`)) suffix += 1
  map.set(`${cleanId}#${suffix}`, canonicalString(payload))
}

function extractEntityMaps(project) {
  const tracks = new Map()
  const clips = new Map()
  const transitions = new Map()
  const markers = new Map()
  const subtitles = new Map()
  const graphicInstances = new Map()
  const media = new Map()

  const timeline = project?.timeline ?? {}
  for (const track of Array.isArray(timeline.tracks) ? timeline.tracks : []) {
    const { clips: _trackClips, transitions: _trackTransitions, ...trackMeta } = track ?? {}
    setMapEntry(tracks, track?.id, trackMeta)
    for (const clip of Array.isArray(track?.clips) ? track.clips : []) {
      setMapEntry(clips, clip?.id, clip)
    }
    for (const tr of Array.isArray(track?.transitions) ? track.transitions : []) {
      setMapEntry(transitions, tr?.id, { ...tr, trackId: track?.id })
    }
  }
  for (const field of OVERLAY_FIELDS) {
    const items = project && Object.hasOwn(project, field) ? project[field] : undefined
    for (const item of Array.isArray(items) ? items : []) {
      setMapEntry(clips, item?.id, { kind: field, item })
    }
  }
  for (const marker of Array.isArray(timeline.markers) ? timeline.markers : []) {
    setMapEntry(markers, marker?.id, marker)
  }
  for (const sub of Array.isArray(timeline.subtitles) ? timeline.subtitles : []) {
    setMapEntry(subtitles, sub?.id, sub)
  }
  for (const inst of Array.isArray(project?.graphicInstances) ? project.graphicInstances : []) {
    setMapEntry(graphicInstances, inst?.id, inst)
  }
  for (const item of Array.isArray(project?.mediaLibrary?.items) ? project.mediaLibrary.items : []) {
    setMapEntry(media, item?.id, item)
  }

  return { tracks, clips, transitions, markers, subtitles, graphicInstances, media }
}

function diffEntityMaps(beforeMap, afterMap) {
  const added = []
  const removed = []
  const updated = []
  for (const [id, afterVal] of afterMap.entries()) {
    if (!beforeMap.has(id)) {
      added.push(id)
    } else if (beforeMap.get(id) !== afterVal) {
      updated.push(id)
    }
  }
  for (const id of beforeMap.keys()) {
    if (!afterMap.has(id)) {
      removed.push(id)
    }
  }
  added.sort()
  removed.sort()
  updated.sort()
  return { added, removed, updated }
}

/**
 * Compute deterministic structural and net-change diff between two OpenReel projects.
 *
 * @param {object} beforeProject
 * @param {object} afterProject
 */
export function computeProjectNetDiff(beforeProject, afterProject) {
  const beforeMaps = extractEntityMaps(beforeProject)
  const afterMaps = extractEntityMaps(afterProject)

  const durationBeforeSec = computeTimelineExtentSec(beforeProject)
  const durationAfterSec = computeTimelineExtentSec(afterProject)
  const durationDeltaSec = Number((durationAfterSec - durationBeforeSec).toFixed(6))

  const inOutChanged = canonicalString(beforeProject?.timeline?.inOut ?? null)
    !== canonicalString(afterProject?.timeline?.inOut ?? null)
  const settingsChanged = canonicalString({
    name: beforeProject?.name ?? '',
    settings: beforeProject?.settings ?? null,
  }) !== canonicalString({
    name: afterProject?.name ?? '',
    settings: afterProject?.settings ?? null,
  })

  const isNoop = normalizeProjectForCompare(beforeProject) === normalizeProjectForCompare(afterProject)

  return {
    isNoop,
    tracks: diffEntityMaps(beforeMaps.tracks, afterMaps.tracks),
    clips: diffEntityMaps(beforeMaps.clips, afterMaps.clips),
    transitions: diffEntityMaps(beforeMaps.transitions, afterMaps.transitions),
    markers: diffEntityMaps(beforeMaps.markers, afterMaps.markers),
    subtitles: diffEntityMaps(beforeMaps.subtitles, afterMaps.subtitles),
    graphicInstances: diffEntityMaps(beforeMaps.graphicInstances, afterMaps.graphicInstances),
    media: diffEntityMaps(beforeMaps.media, afterMaps.media),
    inOutChanged,
    settingsChanged,
    durationBeforeSec,
    durationAfterSec,
    durationDeltaSec,
  }
}

let fallbackDraftSeq = 0

function generateDraftId() {
  const rawUuid = typeof globalThis?.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16)
    : `${Date.now().toString(36)}_${(++fallbackDraftSeq).toString(36)}`
  return `draft_${rawUuid}`
}

/**
 * Bounded, TTL-governed, session-and-project scoped in-memory shadow draft store.
 * @param {{
 *   ttlMs?: number,
 *   maxDrafts?: number,
 *   now?: () => number,
 *   cloneProject?: (project: any) => any
 * }} [options]
 */
export function createShadowDraftManager({
  ttlMs = DEFAULT_SHADOW_DRAFT_TTL_MS,
  maxDrafts = DEFAULT_SHADOW_DRAFT_MAX,
  now = () => Date.now(),
  cloneProject = (project) => structuredClone(project),
} = {}) {
  const entries = new Map()

  function prune() {
    const currentNow = now()
    for (const [id, entry] of entries.entries()) {
      if (currentNow - entry.updatedAt >= ttlMs) {
        entries.delete(id)
      }
    }
  }

  function evictOldestIfNeeded() {
    while (entries.size >= maxDrafts) {
      const oldestKey = entries.keys().next().value
      if (oldestKey === undefined) break
      entries.delete(oldestKey)
    }
  }

  function touchLru(entry) {
    entries.delete(entry.draftId)
    entries.set(entry.draftId, entry)
  }

  function open({
    projectId,
    sessionKey = 'live',
    baseRevision,
    baseRevisionEpoch = 0,
    baseProject,
    workingProject,
    baseProjectRef = null,
    baseActionExecutorRef = null,
    confirmDestructive = false,
    description = '',
  }) {
    prune()
    evictOldestIfNeeded()
    const currentNow = now()
    const draftId = generateDraftId()
    const entry = {
      draftId,
      projectId,
      sessionKey,
      baseRevision,
      baseRevisionEpoch,
      baseProjectRef,
      baseActionExecutorRef,
      baseProject: cloneProject(baseProject),
      workingProject: cloneProject(workingProject ?? baseProject),
      stagedBatchCount: 0,
      stagedOperationCount: 0,
      confirmDestructive: Boolean(confirmDestructive),
      descriptions: description ? [String(description).slice(0, 300)] : [],
      createdAt: currentNow,
      updatedAt: currentNow,
    }
    entries.set(draftId, entry)
    return entry
  }

  function get(draftId, { projectId, sessionKey, touch = true } = {}) {
    prune()
    if (!isValidDraftId(draftId)) {
      throw new ClipDomainError('DRAFT_NOT_FOUND', 'The shadow draft was not found or has expired.', { draftId })
    }
    const entry = entries.get(draftId)
    if (!entry) {
      throw new ClipDomainError('DRAFT_NOT_FOUND', 'The shadow draft was not found or has expired.', { draftId })
    }
    if (projectId !== undefined && entry.projectId !== projectId) {
      throw new ClipDomainError('DRAFT_NOT_FOUND', 'The shadow draft does not belong to this project.', { draftId })
    }
    if (sessionKey !== undefined && entry.sessionKey !== sessionKey) {
      throw new ClipDomainError('DRAFT_NOT_FOUND', 'The shadow draft does not belong to this session.', { draftId })
    }
    if (touch) {
      entry.updatedAt = now()
      touchLru(entry)
    }
    return entry
  }

  function update(draftId, {
    workingProject,
    operationCount = 0,
    description = '',
    confirmDestructive = false,
    expectedBatchCount,
  }) {
    prune()
    const entry = entries.get(draftId)
    if (!entry) {
      throw new ClipDomainError('DRAFT_NOT_FOUND', 'The shadow draft was not found or has expired.', { draftId })
    }
    if (expectedBatchCount !== undefined && entry.stagedBatchCount !== expectedBatchCount) {
      throw ClipDomainError.revisionConflict(
        entry.baseRevision,
        'Another staged update modified this shadow draft while the operation was preparing.',
        entry.baseRevisionEpoch,
      )
    }
    entry.workingProject = cloneProject(workingProject)
    entry.stagedBatchCount += 1
    entry.stagedOperationCount += Number.isFinite(operationCount) && operationCount > 0 ? Math.trunc(operationCount) : 0
    if (confirmDestructive) entry.confirmDestructive = true
    if (description) {
      entry.descriptions = [...entry.descriptions.slice(-19), String(description).slice(0, 300)]
    }
    entry.updatedAt = now()
    touchLru(entry)
    return entry
  }

  function discard(draftId, { projectId, sessionKey } = {}) {
    const entry = get(draftId, { projectId, sessionKey })
    entries.delete(draftId)
    return entry
  }

  function clearForProject(projectId) {
    if (!projectId) return 0
    let removed = 0
    for (const [id, entry] of entries.entries()) {
      if (entry.projectId === projectId) {
        entries.delete(id)
        removed += 1
      }
    }
    return removed
  }

  function clearAll() {
    const count = entries.size
    entries.clear()
    return count
  }

  function has(draftId) {
    prune()
    return isValidDraftId(draftId) && entries.has(draftId)
  }

  function hydrate(rawEntry) {
    prune()
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) return null
    if (!isValidDraftId(rawEntry.draftId)) return null
    if (typeof rawEntry.projectId !== 'string' || !rawEntry.projectId) return null
    if (typeof rawEntry.sessionKey !== 'string' || !rawEntry.sessionKey) return null
    if (!Number.isSafeInteger(rawEntry.baseRevision) || rawEntry.baseRevision < 0) return null
    if (!rawEntry.baseProject || typeof rawEntry.baseProject !== 'object' || Array.isArray(rawEntry.baseProject)) return null
    if (!rawEntry.workingProject || typeof rawEntry.workingProject !== 'object' || Array.isArray(rawEntry.workingProject)) return null
    if (!Number.isFinite(rawEntry.createdAt) || rawEntry.createdAt < 0) return null
    if (!Number.isFinite(rawEntry.updatedAt) || rawEntry.updatedAt < 0) return null
    if (now() - rawEntry.updatedAt >= ttlMs) return null
    if (!entries.has(rawEntry.draftId)) evictOldestIfNeeded()
    const descriptions = Array.isArray(rawEntry.descriptions)
      ? rawEntry.descriptions.filter((item) => typeof item === 'string').slice(-20).map((item) => item.slice(0, 300))
      : []
    const entry = {
      draftId: rawEntry.draftId,
      projectId: rawEntry.projectId,
      sessionKey: rawEntry.sessionKey,
      baseRevision: rawEntry.baseRevision,
      baseRevisionEpoch: Number.isSafeInteger(rawEntry.baseRevisionEpoch) && rawEntry.baseRevisionEpoch >= 0
        ? rawEntry.baseRevisionEpoch
        : 0,
      baseProjectRef: null,
      baseActionExecutorRef: null,
      baseProject: cloneProject(rawEntry.baseProject),
      workingProject: cloneProject(rawEntry.workingProject),
      stagedBatchCount: Number.isSafeInteger(rawEntry.stagedBatchCount) && rawEntry.stagedBatchCount >= 0
        ? rawEntry.stagedBatchCount
        : 0,
      stagedOperationCount: Number.isSafeInteger(rawEntry.stagedOperationCount) && rawEntry.stagedOperationCount >= 0
        ? rawEntry.stagedOperationCount
        : 0,
      confirmDestructive: Boolean(rawEntry.confirmDestructive),
      descriptions,
      createdAt: rawEntry.createdAt,
      updatedAt: rawEntry.updatedAt,
    }
    entries.delete(entry.draftId)
    entries.set(entry.draftId, entry)
    return entry
  }

  function stats() {
    prune()
    return { size: entries.size, maxDrafts, ttlMs, draftIds: [...entries.keys()] }
  }

  return { open, get, has, hydrate, update, discard, clearForProject, clearAll, stats, prune }
}

const SAFE_DRAFT_STATUS_SET = new Set(['open', 'preview', 'committed', 'committed_noop', 'discarded'])

function sanitizeIdArray(raw) {
  if (!Array.isArray(raw)) return []
  return raw.filter((id) => typeof id === 'string' && SAFE_DIFF_ID_RE.test(id)).slice(0, 250)
}

function sanitizeCategoryDiff(raw) {
  return {
    added: sanitizeIdArray(raw?.added),
    removed: sanitizeIdArray(raw?.removed),
    updated: sanitizeIdArray(raw?.updated),
  }
}

/**
 * Sanitize a projected `netDiff` structure across RPC boundaries.
 * @param {any} rawDiff
 */
export function sanitizeNetDiff(rawDiff) {
  return {
    isNoop: rawDiff?.isNoop === true,
    tracks: sanitizeCategoryDiff(rawDiff?.tracks),
    clips: sanitizeCategoryDiff(rawDiff?.clips),
    transitions: sanitizeCategoryDiff(rawDiff?.transitions),
    markers: sanitizeCategoryDiff(rawDiff?.markers),
    subtitles: sanitizeCategoryDiff(rawDiff?.subtitles),
    graphicInstances: sanitizeCategoryDiff(rawDiff?.graphicInstances),
    media: sanitizeCategoryDiff(rawDiff?.media),
    inOutChanged: rawDiff?.inOutChanged === true,
    settingsChanged: rawDiff?.settingsChanged === true,
    durationBeforeSec: roundSec(rawDiff?.durationBeforeSec),
    durationAfterSec: roundSec(rawDiff?.durationAfterSec),
    durationDeltaSec: Number.isFinite(rawDiff?.durationDeltaSec) ? Number(rawDiff.durationDeltaSec.toFixed(6)) : 0,
  }
}

/**
 * Sanitize a shadow draft summary payload returned across the command broker.
 * @param {any} rawDraft
 */
export function sanitizeDraftSummary(rawDraft) {
  const status = typeof rawDraft?.status === 'string' && SAFE_DRAFT_STATUS_SET.has(rawDraft.status)
    ? rawDraft.status
    : 'open'
  const action = typeof rawDraft?.action === 'string' && SHADOW_DRAFT_ACTION_SET.has(rawDraft.action)
    ? rawDraft.action
    : 'stage'
  return {
    draftId: isValidDraftId(rawDraft?.draftId) ? rawDraft.draftId : null,
    action,
    status,
    baseRevision: Number.isSafeInteger(rawDraft?.baseRevision) && rawDraft.baseRevision >= 0 ? rawDraft.baseRevision : 0,
    stagedBatchCount: Number.isInteger(rawDraft?.stagedBatchCount) && rawDraft.stagedBatchCount >= 0 ? rawDraft.stagedBatchCount : 0,
    stagedOperationCount: Number.isInteger(rawDraft?.stagedOperationCount) && rawDraft.stagedOperationCount >= 0 ? rawDraft.stagedOperationCount : 0,
    ...(Number.isSafeInteger(rawDraft?.expiresAt) && rawDraft.expiresAt >= 0 ? { expiresAt: rawDraft.expiresAt } : {}),
    netDiff: sanitizeNetDiff(rawDraft?.netDiff),
  }
}
