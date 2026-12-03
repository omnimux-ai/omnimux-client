/**
 * Request-ID guarded UI presence store for live Agent operations on the OpenReel timeline.
 * Pure JS (zero React import) so Host/Node unit tests can exercise transitions directly.
 */

export const PRESENCE_OPERATIONS = new Set(['clip_edit', 'clip_view', 'clip_analyze', 'clip_export'])
export const DEFAULT_LINGER_MS = 1800

function freezeEmpty() {
  return Object.freeze({
    phase: 'idle',
    activeRequestId: null,
    projectId: null,
    operation: null,
    clipIds: Object.freeze([]),
    range: null,
    playheadSec: null,
    updatedAt: 0,
  })
}

const IDLE_SNAPSHOT = freezeEmpty()

function cleanIdList(rawIds) {
  if (!Array.isArray(rawIds)) return []
  const seen = new Set()
  const out = []
  for (const id of rawIds) {
    if (typeof id !== 'string') continue
    const trimmed = id.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

function cleanRange(rawRange) {
  if (!rawRange || typeof rawRange !== 'object') return null
  const startSec = rawRange.startSec
  const endSec = rawRange.endSec
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) return null
  return Object.freeze({
    startSec: Math.max(0, startSec),
    endSec: Math.max(0, endSec),
  })
}

function cleanPlayhead(rawPlayhead) {
  if (typeof rawPlayhead !== 'number' || !Number.isFinite(rawPlayhead) || rawPlayhead < 0) return null
  return rawPlayhead
}

function mergeRange(a, b) {
  if (!a) return b
  if (!b) return a
  return Object.freeze({
    startSec: Math.min(a.startSec, b.startSec),
    endSec: Math.max(a.endSec, b.endSec),
  })
}

function indexProjectTimeline(project) {
  const byClipId = new Map()
  const byGraphicInstance = new Map()
  const byMediaId = new Map()
  const register = (id, startTime, duration, graphicInstanceId, mediaId) => {
    if (typeof id !== 'string' || !id) return
    const startSec = Number.isFinite(startTime) ? Math.max(0, startTime) : 0
    const endSec = Number.isFinite(duration) && duration > 0 ? startSec + duration : startSec
    const entry = { id, startSec, endSec }
    byClipId.set(id, entry)
    if (typeof graphicInstanceId === 'string' && graphicInstanceId) {
      const bucket = byGraphicInstance.get(graphicInstanceId) ?? []
      bucket.push(entry)
      byGraphicInstance.set(graphicInstanceId, bucket)
    }
    if (typeof mediaId === 'string' && mediaId) {
      const bucket = byMediaId.get(mediaId) ?? []
      bucket.push(entry)
      byMediaId.set(mediaId, bucket)
    }
  }
  const graphicIdOf = (item) => (
    typeof item?.metadata?.graphicInstanceId === 'string' && item.metadata.graphicInstanceId
      ? item.metadata.graphicInstanceId
      : (typeof item?.graphicInstanceId === 'string' ? item.graphicInstanceId : undefined)
  )
  const tracks = Array.isArray(project?.timeline?.tracks) ? project.timeline.tracks : []
  for (const track of tracks) {
    for (const clip of Array.isArray(track?.clips) ? track.clips : []) {
      register(clip?.id, clip?.startTime, clip?.duration, graphicIdOf(clip), clip?.mediaId)
    }
  }
  for (const field of ['textClips', 'shapeClips', 'svgClips', 'stickerClips']) {
    for (const item of Array.isArray(project?.[field]) ? project[field] : []) {
      register(item?.id, item?.startTime, item?.duration, graphicIdOf(item))
    }
  }
  for (const sub of Array.isArray(project?.timeline?.subtitles) ? project.timeline.subtitles : []) {
    const dur = Number.isFinite(sub?.endTime) && Number.isFinite(sub?.startTime)
      ? Math.max(0, sub.endTime - sub.startTime)
      : sub?.duration
    register(sub?.id, sub?.startTime, dur)
  }
  for (const inst of Array.isArray(project?.graphicInstances) ? project.graphicInstances : []) {
    if (typeof inst?.id === 'string' && inst.id) {
      register(inst.id, inst.startTime, inst.duration, inst.id)
    }
  }
  return { byClipId, byGraphicInstance, byMediaId }
}

function accumulateClipRange(ids, index, existingRange) {
  let acc = existingRange
  for (const id of ids) {
    const item = index.byClipId.get(id)
    if (item && item.endSec > item.startSec) {
      acc = mergeRange(acc, cleanRange({ startSec: item.startSec, endSec: item.endSec }))
    }
    const members = index.byGraphicInstance.get(id)
    if (members) {
      for (const m of members) {
        if (m.endSec > m.startSec) {
          acc = mergeRange(acc, cleanRange({ startSec: m.startSec, endSec: m.endSec }))
        }
      }
    }
  }
  return acc
}

export function extractPresenceFromCommand(command, project) {
  const projectId = typeof command?.projectId === 'string' ? command.projectId : (project?.id ?? null)
  const operation = typeof command?.operation === 'string' ? command.operation : null
  const args = command?.args && typeof command.args === 'object' ? command.args : {}
  const index = indexProjectTimeline(project)
  const clipIds = []
  let range = null
  let playheadSec = null

  if (operation === 'clip_edit') {
    const ops = Array.isArray(args.operations) ? args.operations : []
    for (const op of ops) {
      if (!op || typeof op !== 'object') continue
      for (const field of ['clipId', 'clipBId', 'instanceId']) {
        if (typeof op[field] === 'string' && op[field]) {
          clipIds.push(op[field])
        }
      }
      if (typeof op.instanceId === 'string' && index.byGraphicInstance.has(op.instanceId)) {
        for (const member of index.byGraphicInstance.get(op.instanceId)) clipIds.push(member.id)
      }
      if (Array.isArray(op.clipIds)) {
        for (const id of op.clipIds) {
          if (typeof id === 'string' && id) clipIds.push(id)
        }
      }
      if (Number.isFinite(op.startSec) && Number.isFinite(op.endSec) && op.endSec > op.startSec) {
        range = mergeRange(range, cleanRange({ startSec: op.startSec, endSec: op.endSec }))
      } else if (Number.isFinite(op.startSec) && Number.isFinite(op.durationSec) && op.durationSec > 0) {
        range = mergeRange(range, cleanRange({ startSec: op.startSec, endSec: op.startSec + op.durationSec }))
      } else if (Number.isFinite(op.fromSec) && Number.isFinite(op.toSec) && op.toSec > op.fromSec) {
        range = mergeRange(range, cleanRange({ startSec: op.fromSec, endSec: op.toSec }))
      }
      if (Array.isArray(op.ranges)) {
        for (const r of op.ranges) {
          if (r && Number.isFinite(r.fromSec) && Number.isFinite(r.toSec) && r.toSec > r.fromSec) {
            range = mergeRange(range, cleanRange({ startSec: r.fromSec, endSec: r.toSec }))
          } else if (r && Number.isFinite(r.startSec) && Number.isFinite(r.endSec) && r.endSec > r.startSec) {
            range = mergeRange(range, cleanRange({ startSec: r.startSec, endSec: r.endSec }))
          }
        }
      }
      if (playheadSec === null) {
        playheadSec = cleanPlayhead(op.atSec ?? op.timeSec ?? op.startSec)
      }
    }
    range = accumulateClipRange(clipIds, index, range)
    if (playheadSec === null && range) playheadSec = range.startSec
  } else if (operation === 'clip_view') {
    if (Array.isArray(args.clipIds)) clipIds.push(...cleanIdList(args.clipIds))
    range = cleanRange({ startSec: args.fromSec, endSec: args.toSec })
    range = accumulateClipRange(clipIds, index, range)
    playheadSec = cleanPlayhead(args.toSec ?? args.fromSec)
  } else if (operation === 'clip_analyze') {
    if (typeof args.clipId === 'string' && args.clipId) clipIds.push(args.clipId)
    if (typeof args.mediaId === 'string' && index.byMediaId.has(args.mediaId)) {
      for (const entry of index.byMediaId.get(args.mediaId)) clipIds.push(entry.id)
    }
    range = accumulateClipRange(clipIds, index, range)
    if (!range && Number.isFinite(project?.timeline?.duration) && project.timeline.duration > 0) {
      range = cleanRange({ startSec: 0, endSec: project.timeline.duration })
    }
    if (range) playheadSec = range.startSec
  } else if (operation === 'clip_export') {
    const duration = project?.timeline?.duration
    if (Number.isFinite(duration) && duration > 0) {
      range = cleanRange({ startSec: 0, endSec: duration })
      playheadSec = 0
    }
  }

  return {
    projectId,
    operation,
    clipIds: cleanIdList(clipIds),
    range,
    playheadSec,
  }
}

export function extractPresenceFromResult(command, result, project) {
  const projectId = typeof result?.projectId === 'string'
    ? result.projectId
    : (typeof command?.projectId === 'string' ? command.projectId : (project?.id ?? null))
  const operation = typeof command?.operation === 'string' ? command.operation : null
  const index = indexProjectTimeline(project)
  const clipIds = []
  let range = null
  let playheadSec = null

  if (operation === 'clip_edit' && Array.isArray(result?.results)) {
    for (const row of result.results) {
      if (!row || typeof row !== 'object') continue
      for (const field of ['clipId', 'clipBId', 'rightClipId', 'instanceId']) {
        if (typeof row[field] === 'string' && row[field]) clipIds.push(row[field])
      }
      if (typeof row.instanceId === 'string' && index.byGraphicInstance.has(row.instanceId)) {
        for (const member of index.byGraphicInstance.get(row.instanceId)) clipIds.push(member.id)
      }
      for (const listField of ['createdClipIds', 'addedOverlayClipIds', 'memberClipIds', 'updatedClipIds']) {
        if (Array.isArray(row[listField])) clipIds.push(...cleanIdList(row[listField]))
      }
      if (Array.isArray(row.syncedClips)) {
        for (const s of row.syncedClips) {
          if (typeof s?.clipId === 'string' && s.clipId) clipIds.push(s.clipId)
        }
      }
      if (Number.isFinite(row.startSec) && Number.isFinite(row.durationSec) && row.durationSec > 0) {
        range = mergeRange(range, cleanRange({ startSec: row.startSec, endSec: row.startSec + row.durationSec }))
      }
    }
    range = accumulateClipRange(clipIds, index, range)
    if (range) playheadSec = range.startSec
  } else if (operation === 'clip_view' && result && typeof result === 'object') {
    if (Array.isArray(result.selectedClipIds)) clipIds.push(...cleanIdList(result.selectedClipIds))
    range = accumulateClipRange(clipIds, index, range)
    playheadSec = cleanPlayhead(result.playheadSec)
  }

  return {
    projectId,
    operation,
    clipIds: cleanIdList(clipIds),
    range,
    playheadSec,
  }
}

export function createAgentPresenceStore({
  lingerMs = DEFAULT_LINGER_MS,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  let state = IDLE_SNAPSHOT
  let clipSet = new Set()
  let lingerTimer = null
  const listeners = new Set()

  function notify() {
    for (const listener of [...listeners]) {
      try {
        listener(state)
      } catch (error) {
        console.warn('[omnimux-clip] Agent presence subscriber error:', error?.message ?? error)
      }
    }
  }

  function cancelTimer() {
    if (lingerTimer !== null) {
      clearTimer(lingerTimer)
      lingerTimer = null
    }
  }

  function commit(nextState) {
    state = nextState
    clipSet = new Set(nextState.clipIds)
    notify()
  }

  function begin(requestId, payload = {}) {
    if (typeof requestId !== 'string' || !requestId) return
    cancelTimer()
    const clipIds = Object.freeze(cleanIdList(payload.clipIds))
    commit(Object.freeze({
      phase: 'working',
      activeRequestId: requestId,
      projectId: typeof payload.projectId === 'string' ? payload.projectId : null,
      operation: typeof payload.operation === 'string' ? payload.operation : null,
      clipIds,
      range: cleanRange(payload.range),
      playheadSec: cleanPlayhead(payload.playheadSec),
      updatedAt: now(),
    }))
  }

  function finish(requestId, patch = {}) {
    if (typeof requestId !== 'string' || !requestId) return
    if (state.phase === 'idle' || state.activeRequestId !== requestId) return
    cancelTimer()
    const nextClipIds = cleanIdList([...state.clipIds, ...cleanIdList(patch.clipIds)])
    const nextRange = mergeRange(state.range, cleanRange(patch.range))
    const nextPlayhead = cleanPlayhead(patch.playheadSec) ?? state.playheadSec
    commit(Object.freeze({
      phase: 'lingering',
      activeRequestId: requestId,
      projectId: typeof patch.projectId === 'string' ? patch.projectId : state.projectId,
      operation: typeof patch.operation === 'string' ? patch.operation : state.operation,
      clipIds: Object.freeze(nextClipIds),
      range: nextRange,
      playheadSec: nextPlayhead,
      updatedAt: now(),
    }))
    if (lingerMs > 0) {
      lingerTimer = setTimer(() => {
        lingerTimer = null
        if (state.activeRequestId === requestId && state.phase === 'lingering') {
          commit(IDLE_SNAPSHOT)
        }
      }, lingerMs)
      lingerTimer?.unref?.()
    } else {
      commit(IDLE_SNAPSHOT)
    }
  }

  function clear(requestId) {
    if (requestId !== undefined && state.activeRequestId !== requestId) return
    cancelTimer()
    if (state.phase === 'idle') return
    commit(IDLE_SNAPSHOT)
  }

  function getState() {
    return state
  }

  function getClipPresence(primaryId, secondaryId) {
    if (state.phase === 'idle') return null
    if ((typeof primaryId === 'string' && clipSet.has(primaryId))
      || (typeof secondaryId === 'string' && clipSet.has(secondaryId))) {
      return state.phase
    }
    return null
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  return {
    begin,
    finish,
    clear,
    getState,
    getClipPresence,
    subscribe,
  }
}

export const agentPresenceStore = createAgentPresenceStore()
