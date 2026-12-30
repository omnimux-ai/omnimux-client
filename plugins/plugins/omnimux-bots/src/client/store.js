import { BOTS_APPROVAL, BOTS_CHANGED, BOTS_LOCAL_AGENTS_CHANGED, BOTS_MEMORY_CHANGED, BOTS_ROOM_EVENT, BOTS_ROUTE } from '../protocol.js'

const empty = Object.freeze([])
const emptyObject = Object.freeze({})
export const EMPTY_ROOM_COMPOSER = Object.freeze({ draft: '', sending: false, failures: empty })
const emptyLocalAgents = Object.freeze({ builtIn: empty, custom: empty, profiles: empty, retiredProfiles: empty, dirs: empty, refreshedAt: null })
const ACTION_ROUTE_THRESHOLD_BYTES = 24 * 1024
const ACTIVE_ROOM_STORAGE_KEY = 'omnimux:bots:activeRoomId'
const ROOM_COMPOSERS_STORAGE_KEY = 'omnimux:bots:roomComposers'
const MAX_ROOM_COMPOSER_STORAGE_BYTES = 16 * 1024
const MAX_PERSISTED_ROOMS = 20
const MAX_PERSISTED_FAILURES_PER_ROOM = 10
const ACTIVE_TASK_STATUSES = new Set(['running', 'waiting_work', 'waiting_approval'])
const loading = {
  phase: 'loading',
  bots: empty,
  mainBotIds: empty,
  sections: empty,
  rooms: empty,
  envProfiles: empty,
  roomRows: empty,
  roomSpeakers: emptyObject,
  activeRoomId: undefined,
  privateArchives: empty,
  localAgents: emptyLocalAgents,
  prefs: emptyObject,
  ownedSessionIds: empty,
  blockedSessionIds: empty,
  readOnly: false,
  tasks: empty,
  works: empty,
  recentStoppedWorks: empty,
  pausedWorks: empty,
  relayFailures: empty,
  waiting: emptyObject,
  approvals: empty,
  botActivity: emptyObject,
}

function failure(code, details) {
  const error = Object.assign(new Error(code), { code })
  if (details && typeof details === 'object' && !Array.isArray(details)) {
    error.details = details
  }
  return error
}

function withSessionStorage(readStorage, action) {
  try {
    const storage = readStorage()
    return storage && action(storage)
  } catch (error) {
    if (error?.name !== 'SecurityError' && error?.name !== 'QuotaExceededError') throw error
    return undefined
  }
}

function safeComposerStorage(readStorage, action) {
  try {
    const storage = readStorage()
    return storage && action(storage)
  } catch (error) {
    console.debug?.('omnimux-bots: roomComposers storage unavailable', error?.name ?? error?.message)
    return undefined
  }
}

function utf8Size(text) {
  return new TextEncoder().encode(text).byteLength
}

function sanitizeComposerFailures(list) {
  if (!Array.isArray(list)) return empty
  const out = list
    .filter(item => item && typeof item.text === 'string' && typeof item.requestId === 'string' && item.text.length > 0 && item.requestId.length > 0)
    .slice(-MAX_PERSISTED_FAILURES_PER_ROOM)
    .map(item => ({
      text: item.text,
      requestId: item.requestId,
      code: typeof item.code === 'string' && item.code ? item.code : 'internal',
    }))
  return out.length > 0 ? out : empty
}

function loadRoomComposers(readStorage) {
  const map = new Map()
  const raw = safeComposerStorage(readStorage, storage => storage.getItem(ROOM_COMPOSERS_STORAGE_KEY))
  if (typeof raw !== 'string' || !raw || utf8Size(raw) > MAX_ROOM_COMPOSER_STORAGE_BYTES) return map
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return map
    for (const [roomId, entry] of Object.entries(parsed).slice(0, MAX_PERSISTED_ROOMS)) {
      if (!roomId || !entry || typeof entry !== 'object') continue
      const draft = typeof entry.draft === 'string' ? entry.draft : ''
      const failures = sanitizeComposerFailures(entry.failures)
      if (!draft && failures.length === 0) continue
      map.set(roomId, { draft, sending: false, failures })
    }
  } catch (error) {
    console.debug?.('omnimux-bots: ignored invalid persisted roomComposers JSON', error?.message)
  }
  return map
}

export function createBotClient({ fetcher, events, route = BOTS_ROUTE, readStorage = () => globalThis.sessionStorage }) {
  const listeners = new Set()
  const roomEventListeners = new Set()
  const memoryEventListeners = new Set()
  const localAgentEventListeners = new Set()
  const pending = new Map()
  const inFlightCatalogs = new Map()
  const liveSpeakersByRoom = new Map()
  // Room drafts and unsent message bodies stay in this tab's client instance,
  // including when the group stage is temporarily unmounted or reloaded.
  const roomComposers = loadRoomComposers(readStorage)
  const roomComposerListeners = new Set()

  function persistRoomComposers() {
    const entries = []
    for (const [roomId, composer] of roomComposers) {
      const draft = typeof composer?.draft === 'string' ? composer.draft : ''
      const failures = sanitizeComposerFailures(composer?.failures)
      if (!draft && failures.length === 0) continue
      entries.push([roomId, { draft, failures }])
    }
    const bounded = entries.slice(-MAX_PERSISTED_ROOMS)
    while (bounded.length > 0) {
      const payload = JSON.stringify(Object.fromEntries(bounded))
      if (utf8Size(payload) <= MAX_ROOM_COMPOSER_STORAGE_BYTES) {
        safeComposerStorage(readStorage, storage => storage.setItem(ROOM_COMPOSERS_STORAGE_KEY, payload))
        return
      }
      bounded.shift()
    }
    safeComposerStorage(readStorage, storage => storage.removeItem(ROOM_COMPOSERS_STORAGE_KEY))
  }
  const lifetime = new AbortController()
  let activeRoomId = withSessionStorage(readStorage, storage => storage.getItem(ACTIVE_ROOM_STORAGE_KEY)) || undefined
  let snapshot = { ...loading, activeRoomId }
  let currentRead

  function snapshotRoomSpeakers() {
    if (liveSpeakersByRoom.size === 0) return emptyObject
    const out = {}
    for (const [roomId, map] of liveSpeakersByRoom) {
      if (map.size > 0) out[roomId] = [...map.values()]
    }
    return Object.keys(out).length > 0 ? out : emptyObject
  }

  function mergeRoomRowsSpeakers(rows) {
    if (!Array.isArray(rows) || rows.length === 0) return empty
    if (liveSpeakersByRoom.size === 0) return rows
    return rows.map(row => {
      const liveMap = liveSpeakersByRoom.get(row.id)
      if (!liveMap) return row
      const merged = new Map()
      for (const s of row.activeSpeakers ?? []) {
        if (s?.botId) merged.set(s.botId, s)
      }
      for (const [botId, entry] of liveMap) {
        if (entry === null) merged.delete(botId)
        else merged.set(botId, entry)
      }
      return { ...row, activeSpeakers: [...merged.values()] }
    })
  }

  function persistActiveRoomId(roomId) {
    activeRoomId = typeof roomId === 'string' && roomId.trim() !== '' ? roomId.trim() : undefined
    withSessionStorage(readStorage, storage => {
      if (activeRoomId) storage.setItem(ACTIVE_ROOM_STORAGE_KEY, activeRoomId)
      else storage.removeItem(ACTIVE_ROOM_STORAGE_KEY)
    })
  }

  function publish(next) {
    snapshot = next
    for (const listener of listeners) listener()
  }

  async function request(signal, input, targetRoute = route, bodyText, method) {
    const resolvedMethod = method ?? (input === undefined ? 'GET' : 'POST')
    const hasBody = input !== undefined && resolvedMethod !== 'GET' && resolvedMethod !== 'HEAD'
    const needsMethod = resolvedMethod !== 'GET' || method !== undefined
    let response
    try {
      response = await fetcher(targetRoute, {
        signal, credentials: 'same-origin', redirect: 'error',
        ...(needsMethod ? { method: resolvedMethod } : {}),
        ...(hasBody ? {
          headers: { 'content-type': 'application/json' }, body: bodyText ?? JSON.stringify(input),
        } : {}),
      })
    } catch (error) {
      if (signal.aborted) throw error
      throw failure('network')
    }
    if (!response.headers.get('content-type')?.startsWith('application/json')) throw failure('unavailable')
    const value = await response.json().catch(() => undefined)
    if (!response.ok || value?.ok !== true) {
      throw failure(typeof value?.code === 'string' ? value.code : 'unavailable', value?.details)
    }
    return value
  }

  async function refresh() {
    if (lifetime.signal.aborted) return
    currentRead?.abort()
    const read = new AbortController()
    currentRead = read
    try {
      const { snapshot: next } = await request(read.signal)
      if (currentRead !== read || read.signal.aborted) return
      if (!Array.isArray(next?.bots) || !Array.isArray(next.ownedSessionIds) || !Array.isArray(next.blockedSessionIds)) {
        throw failure('unavailable')
      }
      const nextRooms = Array.isArray(next.rooms) ? next.rooms : empty
      if (roomComposers.size > 0) {
        const roomIds = new Set(nextRooms.map(room => room.id))
        for (const roomId of roomComposers.keys()) {
          if (!roomIds.has(roomId)) clearRoomComposer(roomId)
        }
      }
      const nextRoomRows = mergeRoomRowsSpeakers(Array.isArray(next.roomRows) ? next.roomRows : empty)
      publish({
        ...next,
        mainBotIds: Array.isArray(next.mainBotIds) ? next.mainBotIds : empty,
        sections: Array.isArray(next.sections) ? next.sections : empty,
        rooms: nextRooms,
        envProfiles: Array.isArray(next.envProfiles) ? next.envProfiles : empty,
        roomRows: nextRoomRows,
        roomSpeakers: snapshotRoomSpeakers(),
        activeRoomId,
        privateArchives: Array.isArray(next.privateArchives) ? next.privateArchives : empty,
        localAgents: next.localAgents && typeof next.localAgents === 'object' ? next.localAgents : emptyLocalAgents,
        prefs: next.prefs && typeof next.prefs === 'object' ? next.prefs : emptyObject,
        readOnly: next.readOnly === true,
        tasks: Array.isArray(next.tasks) ? next.tasks : empty,
        works: Array.isArray(next.works) ? next.works : empty,
        recentStoppedWorks: Array.isArray(next.recentStoppedWorks) ? next.recentStoppedWorks : empty,
        pausedWorks: Array.isArray(next.pausedWorks) ? next.pausedWorks : empty,
        relayFailures: Array.isArray(next.relayFailures) ? next.relayFailures : empty,
        waiting: next.waiting && typeof next.waiting === 'object' ? next.waiting : emptyObject,
        approvals: Array.isArray(next.approvals) ? next.approvals : empty,
        botActivity: next.botActivity && typeof next.botActivity === 'object' ? next.botActivity : emptyObject,
        phase: 'ready',
      })
    } catch (error) {
      if (currentRead === read && !read.signal.aborted) publish({ ...snapshot, phase: 'error', error: error.code })
    }
  }

  function readCatalogs({ fresh = false, fit = false } = {}) {
    const params = new URLSearchParams()
    if (fresh) params.set('fresh', '1')
    if (fit) params.set('fit', '1')
    const query = params.toString()
    const key = query || 'default'
    if (inFlightCatalogs.has(key)) return inFlightCatalogs.get(key)
    const target = `${route}/catalogs${query ? `?${query}` : ''}`
    const task = request(lifetime.signal, undefined, target).then(value => {
      const result = value?.result ?? {}
      return {
        models: Array.isArray(result.models) ? result.models : [],
        agentPresets: Array.isArray(result.agentPresets) ? result.agentPresets : [],
        permissions: result.permissions && typeof result.permissions === 'object'
          ? result.permissions
          : { options: [] },
      }
    }).finally(() => {
      if (inFlightCatalogs.get(key) === task) inFlightCatalogs.delete(key)
    })
    inFlightCatalogs.set(key, task)
    return task
  }

  async function mutateSubroute(subpath, body, method = 'POST') {
    try {
      const { result } = await request(lifetime.signal, body, `${route}/${subpath}`, undefined, method)
      return result
    } finally {
      void refresh()
    }
  }

  async function postSubroute(subpath, body) {
    return mutateSubroute(subpath, body ?? {}, 'POST')
  }

  async function sendMutation(input, subpath) {
    // Store only the input fingerprint and request ID in this browser tab.
    const encoder = new TextEncoder()
    const identity = subpath === undefined ? input : [subpath, input]
    const fingerprint = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(identity))))
      .reduce((hex, byte) => hex + byte.toString(16).padStart(2, '0'), '')
    const key = `omnimux:bots:pending:${fingerprint}`
    const stored = withSessionStorage(readStorage, storage => storage.getItem(key))
    const requestId = pending.get(key) ?? stored ?? crypto.randomUUID()
    pending.set(key, requestId)
    withSessionStorage(readStorage, storage => storage.setItem(key, requestId))
    const payload = { ...input, requestId }
    const bodyText = JSON.stringify(payload)
    const target = subpath ?? (route === BOTS_ROUTE && encoder.encode(bodyText).byteLength > ACTION_ROUTE_THRESHOLD_BYTES ? 'actions' : undefined)
    try {
      const { result } = await request(lifetime.signal, payload, target === undefined ? route : `${route}/${target}`, bodyText)
      if (pending.get(key) === requestId) pending.delete(key)
      withSessionStorage(readStorage, storage => {
        if (storage.getItem(key) === requestId) storage.removeItem(key)
      })
      return result
    } finally {
      void refresh()
    }
  }

  function getRoomComposer(roomId) {
    return roomComposers.get(roomId) ?? EMPTY_ROOM_COMPOSER
  }

  function updateRoomComposer(roomId, composer) {
    if (!composer.draft && !composer.sending && composer.failures.length === 0) {
      roomComposers.delete(roomId)
    } else {
      roomComposers.set(roomId, composer)
    }
    persistRoomComposers()
    for (const listener of roomComposerListeners) listener()
  }

  function clearRoomComposer(roomId) {
    if (!roomComposers.delete(roomId)) return
    persistRoomComposers()
    for (const listener of roomComposerListeners) listener()
  }

  function postGroupMessage(roomId, { text, to, intent = 'chat', requestId = crypto.randomUUID() } = {}) {
    return mutateSubroute(`groups/${encodeURIComponent(roomId)}/post`, {
      text,
      ...(to !== undefined ? { to } : {}),
      intent,
      requestId,
    }, 'POST')
  }

  async function sendRoomDraft(roomId, retryId) {
    if (lifetime.signal.aborted || snapshot.readOnly || !snapshot.rooms.some(room => room.id === roomId)) return undefined
    const before = getRoomComposer(roomId)
    if (before.sending) return undefined
    const retry = before.failures.find(item => item.requestId === retryId)
    const text = retryId === undefined ? before.draft.trim() : retry?.text
    if (!text) return undefined
    const requestId = retry?.requestId ?? crypto.randomUUID()
    updateRoomComposer(roomId, {
      ...before,
      draft: retry ? before.draft : '',
      sending: true,
      activeRequestId: requestId,
    })

    function finish(code) {
      const current = getRoomComposer(roomId)
      if (current.activeRequestId !== requestId) return
      let failures
      if (code === undefined) {
        failures = current.failures.filter(item => item.requestId !== requestId)
      } else if (retry) {
        failures = current.failures.map(item => item.requestId === requestId ? { ...item, code } : item)
      } else {
        failures = [...current.failures, { text, requestId, code }]
      }
      updateRoomComposer(roomId, { draft: current.draft, sending: false, failures })
    }

    try {
      const result = await postGroupMessage(roomId, { text, requestId })
      finish()
      return result
    } catch (error) {
      finish(error?.code ?? 'internal')
      return undefined
    }
  }

  function handleRoomEvent(raw) {
    const ev = raw?.payload ?? raw
    if (!ev || typeof ev !== 'object') {
      void refresh()
      return
    }
    const roomId = ev.roomId
    if (ev.type === 'room-row' && roomId && ev.row) {
      const nextRows = (snapshot.roomRows ?? empty).map(r => (
        r.id === roomId
          ? { ...r, seq: Math.max(r.seq ?? 0, ev.row.seq ?? 0), lastRow: ev.row }
          : r
      ))
      publish({ ...snapshot, roomRows: nextRows })
    } else if ((ev.type === 'room-speaker' || ev.type === 'room-progress') && roomId && ev.botId) {
      let map = liveSpeakersByRoom.get(roomId)
      if (!map) {
        map = new Map()
        liveSpeakersByRoom.set(roomId, map)
      }
      if (ev.status === 'working') {
        map.set(ev.botId, {
          botId: ev.botId,
          workId: ev.workId,
          callId: ev.callId,
          elapsedMs: ev.elapsedMs,
          startedAt: ev.startedAt ?? Date.now(),
        })
      } else {
        map.set(ev.botId, null)
      }
      publish({
        ...snapshot,
        roomRows: mergeRoomRowsSpeakers(snapshot.roomRows ?? empty),
        roomSpeakers: snapshotRoomSpeakers(),
      })
    } else if (ev.type === 'room-stopped' && roomId) {
      if (ev.all) {
        const map = new Map()
        const room = (snapshot.rooms ?? empty).find(r => r.id === roomId)
        for (const id of room?.members ?? []) map.set(id, null)
        liveSpeakersByRoom.set(roomId, map)
      } else if (ev.botId) {
        let map = liveSpeakersByRoom.get(roomId)
        if (!map) {
          map = new Map()
          liveSpeakersByRoom.set(roomId, map)
        }
        map.set(ev.botId, null)
      }
      publish({
        ...snapshot,
        roomRows: mergeRoomRowsSpeakers(snapshot.roomRows ?? empty),
        roomSpeakers: snapshotRoomSpeakers(),
      })
      void refresh()
    } else if (ev.type === 'room-deleted' && roomId) {
      liveSpeakersByRoom.delete(roomId)
      clearRoomComposer(roomId)
      if (activeRoomId === roomId) {
        const fallback = (snapshot.rooms ?? empty).find(r => r.id !== roomId)?.id
        persistActiveRoomId(fallback)
        publish({ ...snapshot, activeRoomId })
      }
      void refresh()
    } else if (
      ev.type === 'room-call-settled'
      || ev.type === 'room-created'
      || ev.type === 'room-updated'
      || ev.kind === 'tasks'
      || ev.kind === 'todos'
      || ev.kind === 'goal'
    ) {
      void refresh()
    }
    for (const listener of roomEventListeners) listener(ev)
  }

  function handleMemoryEvent(raw) {
    const ev = raw?.payload ?? raw
    if (ev?.refresh === true || ev?.prefsChanged === true || ev?.op === 'config') {
      void refresh()
    }
    for (const listener of memoryEventListeners) listener(ev)
  }

  function memoryQuery({ botId, roomId, ...extra } = {}) {
    const params = new URLSearchParams()
    if (typeof roomId === 'string' && roomId !== '') params.set('roomId', roomId)
    else if (typeof botId === 'string' && botId !== '') params.set('botId', botId)
    for (const [key, value] of Object.entries(extra)) {
      if (value === undefined || value === null || value === '' || value === false) continue
      params.set(key, value === true ? '1' : String(value))
    }
    const qs = params.toString()
    return qs ? `?${qs}` : ''
  }

  function memoryTargetBody({ botId, roomId, ...rest } = {}) {
    return {
      ...(typeof roomId === 'string' && roomId !== '' ? { roomId } : { botId }),
      ...rest,
    }
  }

  async function postMemory(subpath, body) {
    const { result } = await request(lifetime.signal, body ?? {}, `${route}/${subpath}`, undefined, 'POST')
    return result
  }

  function handleLocalAgentEvent(raw) {
    const ev = raw?.payload ?? raw
    void refresh()
    for (const listener of localAgentEventListeners) listener(ev)
  }

  const unsubscribeChanges = events.subscribe(BOTS_CHANGED, refresh)
  const unsubscribeApprovals = events.subscribe(BOTS_APPROVAL, refresh)
  const unsubscribeRoomEvents = events.subscribe(BOTS_ROOM_EVENT, handleRoomEvent)
  const unsubscribeMemoryEvents = events.subscribe(BOTS_MEMORY_CHANGED, handleMemoryEvent)
  const unsubscribeLocalAgentEvents = events.subscribe(BOTS_LOCAL_AGENTS_CHANGED, handleLocalAgentEvent)
  const unsubscribeReconnect = events.subscribe('omnimux:connected', refresh)
  void refresh()

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    subscribeRoomEvents(listener) {
      roomEventListeners.add(listener)
      return () => roomEventListeners.delete(listener)
    },
    subscribeMemoryEvents(listener) {
      memoryEventListeners.add(listener)
      return () => memoryEventListeners.delete(listener)
    },
    subscribeLocalAgents(listener) {
      localAgentEventListeners.add(listener)
      return () => localAgentEventListeners.delete(listener)
    },
    getSnapshot: () => snapshot,
    getActiveRoomId: () => activeRoomId,
    setActiveRoomId(roomId) {
      const nextId = typeof roomId === 'string' && roomId.trim() !== '' ? roomId.trim() : undefined
      if (nextId === activeRoomId && snapshot.activeRoomId === activeRoomId) return
      persistActiveRoomId(nextId)
      publish({ ...snapshot, activeRoomId })
    },
    refresh,
    readCatalogs,
    async readSkills({ botId, roomId } = {}) {
      const params = new URLSearchParams()
      if (botId) params.set('botId', botId)
      if (roomId) params.set('roomId', roomId)
      const qs = params.toString()
      const { result } = await request(lifetime.signal, undefined, `${route}/skills${qs ? `?${qs}` : ''}`)
      return result
    },
    async scanSkills({ path, botId, roomId } = {}) {
      const { result } = await request(lifetime.signal, { path, botId, roomId }, `${route}/skills/scan`, undefined, 'POST')
      return result
    },
    async readEnvProfiles() {
      const { result } = await request(lifetime.signal, undefined, `${route}/env-profiles`)
      return Array.isArray(result?.envProfiles) ? result.envProfiles : empty
    },
    async saveEnvProfile(profile) {
      const result = await mutateSubroute('env-profiles', profile ?? {}, 'POST')
      return result?.envProfile
    },
    deleteEnvProfile(id, { confirm = true } = {}) {
      return mutateSubroute(`env-profiles/${encodeURIComponent(id)}`, { confirm: confirm === true }, 'DELETE')
    },
    checkEnvProfile(id) {
      return mutateSubroute(`env-profiles/${encodeURIComponent(id)}/check`, {}, 'POST')
    },
    async createTeamBlueprint(blueprint) {
      const result = await mutateSubroute('teams', blueprint ?? {}, 'POST')
      if (result?.team?.id) {
        persistActiveRoomId(result.team.id)
      }
      return result
    },
    async readTeamReadiness(teamId) {
      const { result } = await request(lifetime.signal, undefined, `${route}/teams/${encodeURIComponent(teamId)}/readiness`)
      return result
    },
    checkTeamReadiness(teamId) {
      return mutateSubroute(`teams/${encodeURIComponent(teamId)}/readiness/check`, {}, 'POST')
    },
    recordTeamVerification(teamId, payload) {
      return mutateSubroute(`teams/${encodeURIComponent(teamId)}/readiness/verify`, payload ?? {}, 'POST')
    },
    async readPrivateArchives() {
      const { result } = await request(lifetime.signal, undefined, `${route}/private-archives`)
      return Array.isArray(result?.archives) ? result.archives : empty
    },
    releasePrivateArchive(archiveId, { confirmed = true } = {}) {
      return postSubroute(`private-archives/${encodeURIComponent(archiveId)}/release`, {
        confirmed: confirmed === true,
      })
    },
    async readLocalAgents({ probe = false } = {}) {
      const qs = probe ? '?probe=1' : ''
      const { result } = await request(lifetime.signal, undefined, `${route}/local-agents${qs}`)
      return result
    },
    refreshLocalAgents() {
      return mutateSubroute('local-agents/refresh', {}, 'POST')
    },
    async readLocalAgentModels(targetRoute, { fresh = false, cwd } = {}) {
      const params = new URLSearchParams()
      if (targetRoute) params.set('route', String(targetRoute))
      if (fresh) params.set('fresh', '1')
      if (cwd) params.set('cwd', String(cwd))
      const qs = params.toString()
      const { result } = await request(lifetime.signal, undefined, `${route}/local-agents/models${qs ? `?${qs}` : ''}`)
      return result
    },
    addCustomLocalAgent({ name, command, args } = {}) {
      return mutateSubroute('local-agents/custom', { name, command, args }, 'POST')
    },
    removeCustomLocalAgent(id) {
      return mutateSubroute(`local-agents/custom/${encodeURIComponent(id)}`, undefined, 'DELETE')
    },
    addLocalProfile({ baseRoute, name, configDir, env } = {}) {
      return mutateSubroute('local-agents/profiles', { baseRoute, name, configDir, env }, 'POST')
    },
    removeLocalProfile(profileRoute) {
      return mutateSubroute(`local-agents/profiles/${encodeURIComponent(profileRoute)}`, undefined, 'DELETE')
    },
    async readRoomRows(roomId, { seq, beforeSeq, afterSeq, limit = 40, query } = {}) {
      const params = new URLSearchParams()
      if (seq !== undefined) params.set('seq', String(seq))
      if (beforeSeq !== undefined) params.set('beforeSeq', String(beforeSeq))
      if (afterSeq !== undefined) params.set('afterSeq', String(afterSeq))
      if (limit !== undefined) params.set('limit', String(limit))
      if (query !== undefined && String(query).trim() !== '') params.set('query', String(query))
      const qs = params.toString()
      const target = `${route}/groups/${encodeURIComponent(roomId)}/rows${qs ? `?${qs}` : ''}`
      const { result } = await request(lifetime.signal, undefined, target)
      return result
    },
    async createGroup(input) {
      const created = await mutateSubroute('groups', input ?? {}, 'POST')
      if (created?.id) {
        persistActiveRoomId(created.id)
      }
      return created
    },
    updateGroup(roomId, patch) {
      return mutateSubroute(`groups/${encodeURIComponent(roomId)}`, patch ?? {}, 'PATCH')
    },
    async deleteGroup(roomId) {
      const res = await mutateSubroute(`groups/${encodeURIComponent(roomId)}`, undefined, 'DELETE')
      clearRoomComposer(roomId)
      if (activeRoomId === roomId) {
        const fallback = (snapshot.rooms ?? empty).find(r => r.id !== roomId)?.id
        persistActiveRoomId(fallback)
        publish({ ...snapshot, activeRoomId })
      }
      return res
    },
    async ensureGroupSession(roomId) {
      const existingRoom = (snapshot.rooms ?? empty).find(r => r.id === roomId)
      const { result } = await request(
        lifetime.signal,
        {},
        `${route}/groups/${encodeURIComponent(roomId)}/session`,
        undefined,
        'POST',
      )
      if (result?.sessionId && existingRoom?.sessionId !== result.sessionId) {
        void refresh()
      }
      return result
    },
    postGroupMessage,
    getRoomComposer,
    subscribeRoomComposer(listener) {
      roomComposerListeners.add(listener)
      return () => roomComposerListeners.delete(listener)
    },
    setRoomDraft(roomId, draft) {
      const composer = getRoomComposer(roomId)
      if (draft === composer.draft) return
      updateRoomComposer(roomId, { ...composer, draft })
    },
    sendRoomDraft,
    dismissRoomSendFailure(roomId, requestId) {
      const composer = getRoomComposer(roomId)
      if (composer.activeRequestId === requestId) return
      const failures = composer.failures.filter(item => item.requestId !== requestId)
      if (failures.length !== composer.failures.length) updateRoomComposer(roomId, { ...composer, failures })
    },
    retryGroupRelay(roomId, id) {
      return mutateSubroute(`groups/${encodeURIComponent(roomId)}/relay-retry`, { id }, 'POST')
    },
    stopGroup(roomId, { botId, reason } = {}) {
      return mutateSubroute(`groups/${encodeURIComponent(roomId)}/stop`, {
        ...(botId !== undefined ? { botId } : {}),
        ...(reason !== undefined ? { reason } : {}),
      }, 'POST')
    },
    applyGroupTask(roomId, payload) {
      return mutateSubroute(`groups/${encodeURIComponent(roomId)}/tasks`, payload ?? {}, 'POST')
    },
    updateGroupTask(roomId, taskId, payload) {
      return mutateSubroute(
        `groups/${encodeURIComponent(roomId)}/tasks/${encodeURIComponent(taskId)}`,
        payload ?? {},
        'PATCH',
      )
    },
    applyGroupTodo(roomId, payload) {
      return mutateSubroute(`groups/${encodeURIComponent(roomId)}/todos`, payload ?? {}, 'POST')
    },
    applyGroupGoal(roomId, payload) {
      return mutateSubroute(`groups/${encodeURIComponent(roomId)}/goal`, payload ?? {}, 'POST')
    },
    sendTask(taskId, { text, steer = true, mode } = {}) {
      const payload = mode !== undefined ? { text, steer, mode } : { text, steer }
      return sendMutation(payload, `tasks/${encodeURIComponent(taskId)}/send`)
    },
    stopTask(taskId, { reason } = {}) {
      return postSubroute(`tasks/${encodeURIComponent(taskId)}/stop`, reason !== undefined ? { reason } : {})
    },
    retryKickoff(botId) {
      return postSubroute(`bots/${encodeURIComponent(botId)}/kickoff-retry`, {})
    },
    async readTaskReport(taskId, { botId, offset = 0, limit = 8000 } = {}) {
      const params = new URLSearchParams()
      if (botId !== undefined && botId !== '') params.set('botId', String(botId))
      if (offset !== undefined) params.set('offset', String(offset))
      if (limit !== undefined) params.set('limit', String(limit))
      const query = params.toString()
      const target = `${route}/tasks/${encodeURIComponent(taskId)}/report${query ? `?${query}` : ''}`
      const { result } = await request(lifetime.signal, undefined, target)
      return result
    },
    fgHandoff({ botId, expectedSessionId, operationId } = {}) {
      return postSubroute('fg-handoff', {
        botId,
        ...(expectedSessionId !== undefined ? { expectedSessionId } : {}),
        operationId: operationId ?? crypto.randomUUID(),
      })
    },
    resumeWork(workId, opts = {}) {
      return postSubroute(`works/${encodeURIComponent(workId)}/resume`, opts ?? {})
    },
    cancelWork(workId, opts = {}) {
      return postSubroute(`works/${encodeURIComponent(workId)}/cancel`, opts ?? {})
    },
    resolveApproval(approvalId, decision, options) {
      const reason = typeof options === 'string'
        ? options.trim()
        : (typeof options?.reason === 'string' ? options.reason.trim() : '')
      const body = reason ? { decision, reason } : { decision }
      return postSubroute(`approvals/${encodeURIComponent(approvalId)}/resolve`, body)
    },
    async readMemoryView({ botId, roomId, summarize = false, regenerate = false } = {}) {
      const qs = memoryQuery({ botId, roomId, summarize, regenerate })
      const { result } = await request(lifetime.signal, undefined, `${route}/memory${qs}`)
      return result
    },
    async readMemoryHistory({ botId, roomId, before } = {}) {
      const qs = memoryQuery({ botId, roomId, before })
      const { result } = await request(lifetime.signal, undefined, `${route}/memory/history${qs}`)
      return result
    },
    askMemory({ botId, roomId, text } = {}) {
      return postMemory('memory/ask', memoryTargetBody({ botId, roomId, text }))
    },
    addMemory({ botId, roomId, scope, topic, text } = {}) {
      return postMemory('memory/add', memoryTargetBody({
        botId,
        roomId,
        ...(scope !== undefined && scope !== '' ? { scope } : {}),
        ...(topic !== undefined && topic !== '' ? { topic } : {}),
        text,
      }))
    },
    editMemory({ botId, roomId, scope, topic, text, next } = {}) {
      return postMemory('memory/edit', memoryTargetBody({
        botId,
        roomId,
        ...(scope !== undefined && scope !== '' ? { scope } : {}),
        ...(topic !== undefined && topic !== null && topic !== '' ? { topic } : {}),
        text,
        next,
      }))
    },
    forgetMemory({ botId, roomId, scope, topic, text } = {}) {
      return postMemory('memory/forget', memoryTargetBody({
        botId,
        roomId,
        ...(scope !== undefined && scope !== '' ? { scope } : {}),
        ...(topic !== undefined && topic !== null && topic !== '' ? { topic } : {}),
        text,
      }))
    },
    pinMemory({ botId, roomId, scope, topic, text, pin } = {}) {
      return postMemory('memory/pin', memoryTargetBody({
        botId,
        roomId,
        ...(scope !== undefined && scope !== '' ? { scope } : {}),
        ...(topic !== undefined && topic !== null && topic !== '' ? { topic } : {}),
        text,
        pin: Boolean(pin),
      }))
    },
    layerMemory({ botId, roomId, topic, text, always } = {}) {
      return postMemory('memory/layer', memoryTargetBody({
        botId,
        roomId,
        ...(topic !== undefined && topic !== null && topic !== '' ? { topic } : {}),
        text,
        always: Boolean(always),
      }))
    },
    moveMemory({ botId, roomId, scope, topic, text, to } = {}) {
      return postMemory('memory/move', memoryTargetBody({
        botId,
        roomId,
        ...(scope !== undefined && scope !== '' ? { scope } : {}),
        ...(topic !== undefined && topic !== null && topic !== '' ? { topic } : {}),
        text,
        to,
      }))
    },
    restoreMemory({ botId, roomId, id } = {}) {
      return postMemory('memory/restore', memoryTargetBody({ botId, roomId, id }))
    },
    undoTidyMemory({ botId, roomId, scope, batch } = {}) {
      const resolvedScope = (typeof scope === 'string' && scope !== '') ? scope : (roomId ? 'group' : 'own')
      return postMemory('memory/tidy-undo', memoryTargetBody({ botId, roomId, scope: resolvedScope, batch }))
    },
    tidyMemory({ botId, roomId, scope } = {}) {
      return postMemory('memory/tidy', memoryTargetBody({
        botId,
        roomId,
        ...(scope !== undefined && scope !== '' ? { scope } : {}),
      }))
    },
    setMemoryConfig(patch = {}) {
      return mutateSubroute('memory/config', patch ?? {}, 'POST')
    },
    run(input) {
      return sendMutation(input)
    },
    dispose() {
      lifetime.abort()
      currentRead?.abort()
      inFlightCatalogs.clear()
      roomComposers.clear()
      roomComposerListeners.clear()
      liveSpeakersByRoom.clear()
      unsubscribeChanges()
      unsubscribeApprovals()
      unsubscribeRoomEvents()
      unsubscribeMemoryEvents()
      unsubscribeLocalAgentEvents()
      unsubscribeReconnect()
      roomEventListeners.clear()
      memoryEventListeners.clear()
      localAgentEventListeners.clear()
      listeners.clear()
    },
  }
}

export function isMainBot(snapshot, botId) {
  return typeof botId === 'string' && Array.isArray(snapshot?.mainBotIds) && snapshot.mainBotIds.includes(botId)
}

export function isNeverPermissionPreset(preset) {
  if (preset && typeof preset === 'object') {
    if (preset.approval === 'never') return true
    return isNeverPermissionPreset(preset.value ?? preset.id ?? preset.name)
  }
  const clean = String(preset ?? '').trim()
  return clean === 'danger-full-access' || clean === 'never'
}

/**
 * Format the default permission option label with the host-resolved default preset name when known.
 */
export function formatDefaultPermissionLabel(permissionsCatalog, t) {
  const defaultPreset = permissionsCatalog?.defaultPreset
  const options = Array.isArray(permissionsCatalog?.options) ? permissionsCatalog.options : empty
  const matched = defaultPreset ? options.find(opt => opt?.value === defaultPreset) : undefined
  const name = permissionsCatalog?.defaultPresetName || matched?.name || defaultPreset
  if (!name || String(name).trim().toLowerCase() === 'default') return t('permissionDefault')
  return t('permissionDefaultNamed', { name })
}

/**
 * Filter active works to exclude entries already backed by a task in `tasks`, preventing duplicate counts and cards.
 */
export function dedupWorksForTasks(works, tasks) {
  const workList = Array.isArray(works) ? works : empty
  const taskList = Array.isArray(tasks) ? tasks : empty
  if (workList.length === 0 || taskList.length === 0) return workList
  const workIds = new Set()
  const sessionIds = new Set()
  for (const task of taskList) {
    if (!task) continue
    if (task.workId) workIds.add(task.workId)
    if (task.id) workIds.add(`task:${task.id}`)
    if (task.sessionId) sessionIds.add(task.sessionId)
  }
  return workList.filter(work => {
    if (!work) return false
    if (work.workId && workIds.has(work.workId)) return false
    if (work.sessionId && sessionIds.has(work.sessionId)) return false
    return true
  })
}

/**
 * Partition a Bot's valid tasks into expanded items (active + latest terminal + selected historical)
 * and folded older terminal task count.
 */
export function partitionSidebarTasks(tasks, selectedSessionId, { limit = 3, expanded = false } = {}) {
  const list = Array.isArray(tasks) ? tasks.filter(Boolean) : empty
  const active = []
  const indexedTerminal = []
  list.forEach((task, index) => {
    if (isActiveTask(task)) active.push(task)
    else indexedTerminal.push({ task, index })
  })
  indexedTerminal.sort((a, b) => {
    const tsDiff = (b.task.endedAt ?? b.task.updatedAt ?? b.task.startedAt ?? 0)
      - (a.task.endedAt ?? a.task.updatedAt ?? a.task.startedAt ?? 0)
    return tsDiff !== 0 ? tsDiff : (b.index - a.index)
  })
  const sortedTerminal = indexedTerminal.map(item => item.task)
  const recentTerminal = sortedTerminal.slice(0, limit)
  const olderTerminal = sortedTerminal.slice(limit)
  const isSelectedTask = task => Boolean(selectedSessionId && (
    task.sessionId === selectedSessionId
    || (task.segments ?? []).some(part => part?.sessionId === selectedSessionId)
  ))
  if (expanded) {
    return { visible: [...active, ...sortedTerminal], hiddenCount: 0, totalOlderCount: olderTerminal.length }
  }
  const keptOlder = olderTerminal.filter(isSelectedTask)
  return {
    visible: [...active, ...recentTerminal, ...keptOlder],
    hiddenCount: olderTerminal.length - keptOlder.length,
    totalOlderCount: olderTerminal.length,
  }
}

/**
 * Format elapsed waiting time since `sinceMs` using localized sec/min units.
 */
export function formatWaitingDuration(sinceMs, t, nowMs = Date.now()) {
  if (typeof sinceMs !== 'number' || !Number.isFinite(sinceMs) || sinceMs <= 0) return ''
  const seconds = Math.max(0, Math.floor((nowMs - sinceMs) / 1000))
  if (seconds < 60) return t('waitingElapsedSec', { seconds })
  return t('waitingElapsedMin', { minutes: Math.floor(seconds / 60) })
}

export function ownSession(bots, sessionId) {
  if (typeof sessionId !== 'string') return undefined
  for (const bot of bots) {
    if (bot.sessionId === sessionId) return { bot, current: true }
    if ((bot.segments ?? []).some(part => part.sessionId === sessionId)) return { bot, current: false }
    for (const task of (bot.tasks ?? [])) {
      if (task.sessionId === sessionId) return { bot, task, current: true }
      if ((task.segments ?? []).some(part => part.sessionId === sessionId)) return { bot, task, current: false }
    }
  }
}

export function isActiveTask(task) {
  return Boolean(task && ACTIVE_TASK_STATUSES.has(task.status))
}

export function tasksForChat(snapshot, sessionId) {
  const match = ownSession(snapshot?.bots ?? [], sessionId)
  if (!match) return empty
  const allTasks = Array.isArray(snapshot?.tasks) && snapshot.tasks.length > 0
    ? snapshot.tasks
    : (match.bot.tasks ?? []).map(t => ({ ...t, botId: match.bot.id, origin: t.origin ?? 'task' }))
  const filtered = match.task
    ? allTasks.filter(t => t.id === match.task.id)
    : allTasks.filter(t => t.botId === match.bot.id && !t.roomId)
  return [...filtered].sort((a, b) => {
    const activeDiff = Number(isActiveTask(b)) - Number(isActiveTask(a))
    if (activeDiff !== 0) return activeDiff
    return (b.startedAt ?? b.endedAt ?? 0) - (a.startedAt ?? a.endedAt ?? 0)
  })
}

export function worksForBot(snapshot, botId, task) {
  const list = Array.isArray(snapshot?.works) ? snapshot.works : empty
  if (task) {
    return list.filter(w => (
      (task.workId && (w.workId === task.workId || w.rootWorkId === task.workId))
      || (task.sessionId && w.sessionId === task.sessionId)
    ))
  }
  return list.filter(w => w.fromBotId === botId || w.toBotId === botId)
}

export function pausedWorksForBot(snapshot, botId, task) {
  const list = Array.isArray(snapshot?.pausedWorks) ? snapshot.pausedWorks : empty
  if (task) {
    return list.filter(p => (
      (task.workId && p.id === task.workId)
      || (task.parentWorkId && p.id === task.parentWorkId)
    ))
  }
  return list.filter(p => p.from === botId || p.to === botId)
}

export function stoppedWorksForBot(snapshot, botId, task) {
  const list = Array.isArray(snapshot?.recentStoppedWorks) ? snapshot.recentStoppedWorks : empty
  if (task) {
    return list.filter(w => (
      (task.workId && (w.workId === task.workId || w.rootWorkId === task.workId))
      || (task.sessionId && w.sessionId === task.sessionId)
    ))
  }
  return list.filter(w => w.fromBotId === botId || w.toBotId === botId)
}

export function attentionItems(snapshot) {
  const approvals = Array.isArray(snapshot?.approvals) ? snapshot.approvals : empty
  const pausedWorks = Array.isArray(snapshot?.pausedWorks) ? snapshot.pausedWorks : empty
  const approvalItems = [...approvals]
    .sort((a, b) => (a?.at ?? a?.createdAt ?? 0) - (b?.at ?? b?.createdAt ?? 0))
    .map(entry => ({
      kind: 'approval',
      id: entry.id,
      key: `approval:${entry.id}`,
      botId: entry.botId ?? null,
      taskId: entry.taskId ?? null,
      taskTitle: entry.taskTitle ?? null,
      sessionId: entry.sessionId ?? null,
      roomId: entry.roomId ?? null,
      toolName: entry.toolName ?? '',
      reason: entry.reason ?? '',
      displayReason: entry.displayReason,
      answerable: entry.answerable !== false,
      at: entry.at ?? entry.createdAt ?? 0,
      raw: entry,
    }))
  const pausedItems = [...pausedWorks]
    .sort((a, b) => (a?.at ?? 0) - (b?.at ?? 0))
    .map(work => ({
      kind: 'paused',
      id: work.id,
      key: `paused:${work.id}`,
      workRef: work.ref ?? null,
      botId: work.to ?? work.from ?? null,
      fromBotId: work.from ?? null,
      fromName: work.fromName ?? null,
      toBotId: work.to ?? null,
      toName: work.toName ?? null,
      sessionId: work.sessionId ?? null,
      roomId: work.roomId ?? null,
      pauseReason: work.reason ?? 'paused',
      pauseKind: work.kind ?? 'no_progress',
      goal: work.goal ?? '',
      question: work.question ?? '',
      at: work.at ?? 0,
      raw: work,
    }))
  if (approvalItems.length === 0 && pausedItems.length === 0) return empty
  return [...approvalItems, ...pausedItems]
}

export function pauseReasonLabelKey(reason) {
  if (reason === 'idle_loop') return 'pauseReasonIdleLoop'
  if (reason === 'ask_back_limit') return 'pauseReasonAskBackLimit'
  if (reason === 'rework_limit') return 'pauseReasonReworkLimit'
  if (reason === 'interrupted_tools') return 'pauseReasonInterruptedTools'
  if (reason === 'room_delivery_unknown') return 'roomDeliveryUnconfirmed'
  return 'pauseReasonPaused'
}

export function cancelCauseLabelKey(cause) {
  if (cause === 'user') return 'cancelCauseUser'
  if (cause === 'parent_cancel') return 'cancelCauseParent'
  if (cause === 'timeout') return 'cancelCauseTimeout'
  if (cause === 'force_finish') return 'cancelCauseForceFinish'
  return undefined
}

export function askStateLabelKey(state) {
  if (state === 'awaiting-answer') return 'askStateAwaiting'
  if (state === 'answered-delivered') return 'askStateDelivered'
  return undefined
}

export function approvalsForChat(snapshot, sessionId, botId, task) {
  const list = Array.isArray(snapshot?.approvals) ? snapshot.approvals : empty
  if (task) {
    return list.filter(a => a.sessionId === sessionId || a.taskId === task.id)
  }
  return list.filter(a => a.sessionId === sessionId || a.botId === botId)
}

export function approvalsForRoom(snapshot, roomId) {
  if (!roomId) return empty
  const list = Array.isArray(snapshot?.approvals) ? snapshot.approvals : empty
  return list.filter(a => a.roomId === roomId)
}

export function pausedWorksForRoom(snapshot, roomId) {
  if (!roomId) return empty
  const list = Array.isArray(snapshot?.pausedWorks) ? snapshot.pausedWorks : empty
  return list.filter(w => w.roomId === roomId)
}

function isPrivateDelegation(item) {
  return item?.visibility === 'private' || item?.privacyScoped === true
}

/**
 * Merges active, paused, and recently stopped delegation records belonging to `roomId`,
 * strictly excluding private/privacy-scoped entries and deduplicating in favor of live states.
 */
export function delegationsForRoom(snapshot, roomId) {
  if (!roomId) return empty
  const byId = new Map()
  const upsert = (entry, priority) => {
    if (!entry || entry.roomId !== roomId) return
    const key = entry.workId ?? entry.id
    if (!key) return
    if (isPrivateDelegation(entry)) {
      byId.delete(key)
      return
    }
    const existing = byId.get(key)
    if (!existing || priority >= existing.priority) {
      const prev = existing?.item ?? {}
      byId.set(key, {
        priority,
        item: {
          ...prev,
          ...entry,
          workId: key,
          fromBotId: entry.fromBotId ?? entry.from ?? prev.fromBotId ?? null,
          toBotId: entry.toBotId ?? entry.to ?? prev.toBotId ?? null,
          title: entry.title ?? entry.goal ?? prev.title ?? '',
          createdAt: entry.createdAt ?? prev.createdAt,
          endedAt: entry.endedAt ?? prev.endedAt,
          updatedAt: entry.updatedAt ?? entry.at ?? entry.endedAt ?? prev.updatedAt ?? 0,
        },
      })
    }
  }
  for (const w of (Array.isArray(snapshot?.recentStoppedWorks) ? snapshot.recentStoppedWorks : empty)) {
    upsert({ ...w, status: w.status ?? 'stopped', stage: 'stopped' }, 1)
  }
  for (const w of (Array.isArray(snapshot?.works) ? snapshot.works : empty)) {
    upsert({ ...w, stage: 'active' }, 2)
  }
  for (const p of (Array.isArray(snapshot?.pausedWorks) ? snapshot.pausedWorks : empty)) {
    upsert({
      workId: p.id,
      ref: p.ref ?? null,
      roomId: p.roomId,
      visibility: p.visibility,
      privacyScoped: p.privacyScoped,
      fromBotId: p.from ?? null,
      fromName: p.fromName ?? null,
      toBotId: p.to ?? null,
      toName: p.toName ?? null,
      sessionId: p.sessionId ?? null,
      status: 'paused',
      pauseReason: p.reason,
      title: p.goal ?? '',
      updatedAt: p.at ?? 0,
      stage: 'paused',
    }, 3)
  }
  if (byId.size === 0) return empty
  const isSettled = item => item.stage === 'stopped' || item.status === 'stopped' || item.status === 'done' || item.status === 'failed'
  return [...byId.values()]
    .map(entry => entry.item)
    .sort((a, b) => {
      const settledDiff = Number(isSettled(a)) - Number(isSettled(b))
      if (settledDiff !== 0) return settledDiff
      const tsA = a.endedAt ?? a.updatedAt ?? a.createdAt ?? 0
      const tsB = b.endedAt ?? b.updatedAt ?? b.createdAt ?? 0
      return tsB - tsA
    })
}

export function activeSpeakersForRoom(snapshot, roomId, liveMap) {
  if (!roomId) return empty
  const row = Array.isArray(snapshot?.roomRows) ? snapshot.roomRows.find(r => r.id === roomId) : undefined
  const fromRow = Array.isArray(row?.activeSpeakers) ? row.activeSpeakers : empty
  const fromSnapshot = Array.isArray(snapshot?.roomSpeakers?.[roomId]) ? snapshot.roomSpeakers[roomId] : empty
  const merged = new Map()
  for (const s of fromRow) {
    if (s?.botId) merged.set(s.botId, s)
  }
  for (const s of fromSnapshot) {
    if (s?.botId) merged.set(s.botId, s)
  }
  if (liveMap instanceof Map) {
    for (const [botId, entry] of liveMap) {
      if (entry === null) merged.delete(botId)
      else if (entry?.botId) merged.set(botId, entry)
    }
  }
  return merged.size > 0 ? [...merged.values()] : empty
}

export function resolveApprovalReason(approval, locale) {
  if (!approval) return ''
  const display = approval.displayReason
  if (display && typeof display === 'object') {
    const rawLocale = String(locale ?? (typeof document !== 'undefined' ? document.documentElement?.lang : '') ?? '').toLowerCase()
    const baseLocale = rawLocale.split(/[-_]/)[0]
    const localized = display[rawLocale] ?? display[baseLocale] ?? display.zh ?? display.en
    if (typeof localized === 'string' && localized.trim()) return localized.trim()
  }
  const raw = String(approval.reason || approval.summary || approval.toolName || '').trim()
  return raw
}

export function roomForComposerSession(snapshot, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return undefined
  const rooms = Array.isArray(snapshot?.rooms) ? snapshot.rooms : empty
  return rooms.find(r => r?.sessionId === sessionId)
}

export function bindComposerBlocks(client, blocks, locale, reason, readOnlyReason) {
  const active = new Map()
  function bind(sessionId, initialResolver) {
    const store = blocks.storeFor(sessionId)
    let getReason = initialResolver
    let owned
    const sync = () => {
      const current = store.getSnapshot()
      if (current !== undefined && current !== owned) return
      const text = getReason()
      if (current?.reason === text) return
      owned = { reason: text }
      blocks.set(sessionId, owned)
    }
    const stop = store.subscribe(sync)
    sync()
    return {
      sync,
      setReasonResolver(next) {
        if (next === getReason) return
        getReason = next
        sync()
      },
      release() {
        stop()
        if (store.getSnapshot() === owned) blocks.set(sessionId, undefined)
      },
    }
  }
  function update() {
    const snap = client.getSnapshot()
    const desired = new Map()
    for (const id of (snap.blockedSessionIds ?? empty)) {
      if (id) desired.set(id, reason)
    }
    if (snap.readOnly === true) {
      const roReason = typeof readOnlyReason === 'function' ? readOnlyReason : reason
      for (const room of (snap.rooms ?? empty)) {
        if (room?.sessionId && !desired.has(room.sessionId)) {
          desired.set(room.sessionId, roReason)
        }
      }
    }
    for (const [id, block] of active) {
      if (desired.has(id)) continue
      block.release()
      active.delete(id)
    }
    for (const [id, resolver] of desired) {
      const existing = active.get(id)
      if (existing) existing.setReasonResolver(resolver)
      else active.set(id, bind(id, resolver))
    }
  }
  const stopChanges = client.subscribe(update)
  const stopLocale = locale.subscribe(() => { for (const block of active.values()) block.sync() })
  update()
  return () => {
    stopChanges()
    stopLocale()
    for (const block of active.values()) block.release()
  }
}
