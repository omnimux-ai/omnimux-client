import { randomUUID } from 'node:crypto'

// Match the pinned WorkspaceBrowser result windows. DSH owns matching and ranking.
const RESULT_LIMIT = 20
const EXPANDED_RESULT_LIMIT = 100
const QUERY_LIMIT = 500
const SNIPPET_LIMIT = 240
const QUERY_WORK_LIMIT = 1_000
const FIELDS = ['prompt', 'response']
const PROJECT_ORIGINS = [null, 'rewind']
const EVENT_BY_FIELD = new Map([['prompt', 'user/message'], ['response', 'assistant/message']])
const ARCHIVE_CHOICES = new Set(['exclude', 'include', 'only'])
const CURSOR_LIFETIME_MS = 15 * 60 * 1000
const MAX_CURSORS = 32
const MAX_CURSOR_BYTES = 4 * 1024 * 1024

function searchError(code, message, cause) {
  return Object.assign(new Error(message, { cause }), { code })
}

/** A continuation carries only previously excluded IDs. The request must still pass the owner gate. */
export function createProjectSearchContinuations(now = Date.now) {
  const entries = new Map()
  let bytes = 0
  const remove = (cursor, entry) => {
    entries.delete(cursor)
    bytes -= entry.size
  }

  return {
    read(cursor, peer, query, archived) {
      const entry = entries.get(cursor)
      if (!entry || entry.expiresAt <= now() || entry.peer.deref() !== peer
        || entry.query !== query || entry.archived !== archived) {
        throw searchError('stale', 'Project search page expired or does not match the search.')
      }
      entry.expiresAt = now() + CURSOR_LIFETIME_MS
      entries.delete(cursor)
      entries.set(cursor, entry)
      return entry.seen
    },
    write(peer, query, archived, seen) {
      const size = Buffer.byteLength(JSON.stringify(seen))
      if (size > MAX_CURSOR_BYTES) throw searchError('limit', 'Project search pagination capacity reached.')
      const expiresAt = now() + CURSOR_LIFETIME_MS
      for (const [cursor, entry] of entries) {
        if (entry.expiresAt > now() && entry.peer.deref()
          && entries.size < MAX_CURSORS && bytes + size <= MAX_CURSOR_BYTES) break
        remove(cursor, entry)
      }
      const cursor = randomUUID()
      entries.set(cursor, { peer: new WeakRef(peer), query, archived, seen, size, expiresAt })
      bytes += size
      return cursor
    },
    clear() {
      entries.clear()
      bytes = 0
    },
  }
}

function parseRequest(request) {
  const query = typeof request?.query === 'string' ? request.query.trim() : ''
  const archived = request?.archived ?? 'exclude'
  const seen = request?.seen ?? []
  if (query.length === 0 || query.length > QUERY_LIMIT || query.includes('\0')
    || !ARCHIVE_CHOICES.has(archived) || !Array.isArray(seen)
    || seen.some(id => typeof id !== 'string' || id.length === 0)) {
    throw searchError('bad-request', 'Invalid session search request.')
  }
  return { query, archived, seen, expanded: request.expanded === true, continuation: request.continuation === true }
}

function toSearchItem(sessionId, match) {
  const snippet = Array.from(match.snippet).slice(0, SNIPPET_LIMIT).join('')
  const highlights = match.highlights
    .filter(({ start }) => start < snippet.length)
    .map(({ start, end }) => ({ start, end: Math.min(end, snippet.length) }))
  return { sessionId, field: match.field, snippet, highlights }
}

function charge(budget, signal) {
  signal.throwIfAborted()
  if (budget.remaining-- === 0) {
    throw searchError('unavailable', 'DSH session search exceeded its work budget.')
  }
}

async function isCurrent(sessionQuery, sessionId, match, signal, budget) {
  const expected = EVENT_BY_FIELD.get(match.field)
  if (!expected || !Number.isSafeInteger(match.seq) || match.seq < 0) return false
  charge(budget, signal)
  try {
    const { target } = await sessionQuery.traceEvent({ sessionId, seq: match.seq }, signal)
    signal.throwIfAborted()
    return target.sessionId === sessionId && target.seq === match.seq && target.type === expected
      && target.time === match.time && target.surface === 'current'
  } catch (error) {
    signal.throwIfAborted()
    if (error?.code === 'SESSION_QUERY_EVENT_NOT_FOUND' || error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return false
    throw error
  }
}

// Only called for lineages admitted by projectVisibility. An ordinary fork
// records the size of its copied prefix but not its source. A rewind can
// shorten that prefix, never extend it to cover the fork's own messages.
function projectMessageStart(headers, sessionQuery, signal, budget) {
  const starts = new Map()
  return async id => {
    const path = []
    let current = id
    while (!starts.has(current)) {
      const header = headers.get(current)
      path.push(header)
      if (header.parentSession === undefined) break
      current = header.parentSession
    }
    let start = starts.get(current) ?? 0
    for (const header of path.reverse()) {
      if (start > 0 || (header.parentSession === undefined && header.isSeeded)) {
        charge(budget, signal)
        const observation = await sessionQuery.observeSession(header.id, { signal, projectionMode: 'none' })
        try {
          signal.throwIfAborted()
          const count = observation.inheritedEventCount
          if (observation.header.id !== header.id || !Number.isSafeInteger(count) || count < 0) {
            throw searchError('unavailable', 'Cannot verify the inherited Project message range.')
          }
          start = header.parentSession === undefined ? count : Math.min(start, count)
        } finally {
          observation[Symbol.dispose]()
        }
      }
      starts.set(header.id, start)
    }
    return start
  }
}

async function currentMatch(hit, { sessionQuery, sessionSearch, query, limit, signal, budget, messageStart }) {
  const { sessionId, match } = hit
  const from = await messageStart(sessionId)
  if (match.seq >= from && await isCurrent(sessionQuery, sessionId, match, signal, budget)) return match
  // The strongest indexed event may no longer be on the current surface.
  // A different matching event in the same session can still be eligible.
  charge(budget, signal)
  const result = await sessionSearch.searchSession({
    sessionId, query, fields: FIELDS, limit, ...(from > 0 ? { seq: { from } } : {}),
  }, { signal })
  signal.throwIfAborted()
  if (result.sessionId !== sessionId || result.items.length > limit) {
    throw new Error('DSH returned an invalid Project event search result.')
  }
  for (const item of result.items) {
    if (item.seq < from || (item.seq === match.seq && item.field === match.field)) continue
    if (await isCurrent(sessionQuery, sessionId, item, signal, budget)) return item
  }
  if (result.hasMore) throw searchError('unavailable', 'Could not verify every matching Project event within the search limit.')
  return undefined
}

async function collectMatches(projectIds, windowSize, continuation, deps) {
  const { query, sessionSearch, limit, signal, budget } = deps
  const remaining = new Set(projectIds)
  const items = []
  while (remaining.size > 0) {
    charge(budget, signal)
    const frames = sessionSearch.stream({
      query, includeSessionIds: [...remaining], origins: PROJECT_ORIGINS, requireCwd: true, fields: FIELDS,
      limit: Math.min(windowSize + 1, limit),
    }, { signal, continuation, preferContentExcerpt: true })
    let status
    let received = 0
    for await (const frame of frames) {
      signal.throwIfAborted()
      if (frame.type === 'done') {
        status = frame
        break
      }
      if (frame.type !== 'matches') throw new Error('DSH returned an invalid Project search frame.')
      for (const hit of frame.items) {
        received += 1
        if (!remaining.delete(hit.sessionId) || !EVENT_BY_FIELD.has(hit.match.field)
          || received > Math.min(windowSize + 1, limit)) {
          throw new Error('DSH returned an invalid Project search result.')
        }
        if (items.length > windowSize) continue
        const match = await currentMatch(hit, deps)
        if (match !== undefined) items.push(toSearchItem(hit.sessionId, match))
      }
    }
    if (!status || (received === 0 && status.hasMore)) {
      throw new Error('DSH session search ended without a result.')
    }
    if (items.length > windowSize || !status.hasMore || remaining.size === 0) {
      return {
        items: items.slice(0, windowSize), hasMore: items.length > windowSize, available: true,
        complete: status.complete,
        ...(status.progress === undefined ? {} : { progress: { state: status.progress.state } }),
      }
    }
    continuation = true
  }
  return { items: [], hasMore: false, available: true, complete: true }
}

// Rewinds point to archived sources. Older ordinary forks can also name a
// parent. Resolve ownership before applying archive, directory and page filters.
function projectVisibility(headers, ownedIds) {
  const allowed = new Map()
  for (const id of ownedIds) allowed.set(id, false)
  return id => {
    if (allowed.has(id)) return allowed.get(id)
    const path = []
    let current = id
    let visible = false
    while (!allowed.has(current)) {
      const header = headers.get(current)
      if (!header || !PROJECT_ORIGINS.includes(header.origin ?? null)) break
      // Mark the path unavailable until it reaches a verified root. A cycle
      // or a missing ancestor must never admit an excerpt.
      allowed.set(current, false)
      path.push(current)
      if (header.parentSession === undefined) {
        visible = header.origin !== 'rewind'
        break
      }
      current = header.parentSession
    }
    if (visible || allowed.get(current)) {
      for (const part of path) allowed.set(part, true)
      return true
    }
    return false
  }
}

/** Search current Project messages with Host ownership applied before ranking and again before returning excerpts. */
export async function searchProjectSessions(request, { getSearchServices, readOwnedSessionIds, signal, pagination }) {
  const { query, archived, seen: explicitSeen, expanded, continuation } = parseRequest(request)
  signal.throwIfAborted()
  let seen = explicitSeen
  if (request.cursor !== undefined) {
    if (!pagination || request.seen !== undefined || typeof request.cursor !== 'string' || request.cursor.length !== 36) {
      throw searchError('bad-request', 'Invalid Project search cursor.')
    }
    seen = pagination.cache.read(request.cursor, pagination.peer, query, archived)
  }

  const { sessionQuery, sessionSearch, workspaceRegistry } = getSearchServices?.() ?? {}
  if (typeof sessionQuery?.listSessions !== 'function' || typeof sessionQuery.traceEvent !== 'function'
    || (!workspaceRegistry && archived !== 'include')) {
    throw searchError('unavailable', 'DSH session search is unavailable.')
  }
  const capabilities = sessionSearch?.capabilities()
  if (!capabilities?.enabled) return { items: [], hasMore: false, available: false, complete: true }
  const visible = await sessionQuery.listSessions(signal)
  signal.throwIfAborted()
  const headers = new Map(visible.map(({ header }) => [header.id, header]))
  const canSearch = projectVisibility(headers, readOwnedSessionIds())
  const excluded = new Set(seen)
  const archiveIds = new Set(workspaceRegistry?.archivedSessionIds)
  const projects = visible
    .filter(({ header }) => header.cwd !== undefined && !excluded.has(header.id) && canSearch(header.id)
      && (archived === 'include' || archiveIds.has(header.id) === (archived === 'only')))
    .map(({ header }) => header.id)

  const windowSize = expanded ? EXPANDED_RESULT_LIMIT : RESULT_LIMIT
  const budget = { remaining: QUERY_WORK_LIMIT }
  const result = await collectMatches(projects, windowSize, continuation, {
    sessionQuery, sessionSearch, query, limit: capabilities.maxLimit, signal, budget,
    messageStart: projectMessageStart(headers, sessionQuery, signal, budget),
  })
  signal.throwIfAborted()
  const stillVisible = projectVisibility(headers, readOwnedSessionIds())
  if (result.items.some(({ sessionId }) => !stillVisible(sessionId))) {
    throw searchError('stale', 'Bot session ownership changed during search.')
  }
  const cursor = result.hasMore && pagination
    ? pagination.cache.write(pagination.peer, query, archived, [...new Set([...seen, ...result.items.map(hit => hit.sessionId)])])
    : undefined
  return { ...result, ...(cursor === undefined ? {} : { cursor }) }
}
