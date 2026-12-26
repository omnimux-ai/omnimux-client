import { randomUUID } from 'node:crypto'

// Match the pinned WorkspaceBrowser result windows. DSH owns matching and ranking.
const RESULT_LIMIT = 20
const EXPANDED_RESULT_LIMIT = 100
const QUERY_LIMIT = 500
const SNIPPET_LIMIT = 240
const PROVIDER_CALL_LIMIT = 100
// The SessionQuery SQLite provider uses 15 bind parameters besides the Session IDs.
const PROJECT_ID_FILTER_LIMIT = 32_766 - 15
const MESSAGE_TYPES = ['user/message', 'assistant/message']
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
  return { query, archived, seen, expanded: request.expanded === true }
}

function limitSnippet(text) {
  let result = ''
  let length = 0
  for (const character of text) {
    result += character
    if (++length === SNIPPET_LIMIT) break
  }
  return result
}

async function collectMatches(provider, query, ids, signal, budget, windowSize) {
  const projectIds = new Set(ids)
  const request = {
    query,
    sessionFilters: [{ kind: 'id', values: ids }],
    eventFilters: [
      { kind: 'type', values: MESSAGE_TYPES },
      { kind: 'surface', values: ['current'] },
    ],
  }
  const cursors = new Set()
  const matches = new Map()
  let cursor
  while (budget.remaining > 0) {
    signal.throwIfAborted()
    budget.remaining -= 1
    const limit = budget.pageSize
    let page
    try {
      page = await provider.searchSessions({ ...request, limit, ...(cursor === undefined ? {} : { cursor }) }, { signal })
    } catch (error) {
      signal.throwIfAborted()
      if (cursor === undefined && error?.code === 'SESSION_QUERY_INVALID_LIMIT' && limit > 1) {
        budget.pageSize = Math.floor(limit / 2)
        continue
      }
      if (cursor !== undefined && error?.code === 'SESSION_QUERY_STALE_CURSOR') {
        cursor = undefined
        cursors.clear()
        matches.clear()
        continue
      }
      throw error
    }
    signal.throwIfAborted()
    if (page.items.length > limit || cursors.has(page.nextCursor)) {
      throw new Error('DSH returned an invalid session search page.')
    }
    for (const { header, bestMatch } of page.items) {
      if (projectIds.has(header.id) && bestMatch.sessionId === header.id && bestMatch.surface === 'current'
        && MESSAGE_TYPES.includes(bestMatch.type) && !matches.has(header.id)) {
        matches.set(header.id, {
          sessionId: header.id, snippet: limitSnippet(bestMatch.snippet),
          field: bestMatch.type === 'user/message' ? 'prompt' : 'response', highlights: [],
        })
        if (matches.size > windowSize) return [...matches.values()]
      }
    }
    if (page.nextCursor === undefined) return [...matches.values()]
    cursor = page.nextCursor
    cursors.add(cursor)
  }
  throw searchError('unavailable', 'DSH session search exceeded its provider call budget.')
}

/** Search current Project messages with Host ownership applied before ranking and again before returning excerpts. */
export async function searchProjectSessions(request, { getSearchServices, readOwnedSessionIds, signal, pagination }) {
  const { query, archived, seen: explicitSeen, expanded } = parseRequest(request)
  signal.throwIfAborted()
  let seen = explicitSeen
  if (request.cursor !== undefined) {
    if (!pagination || request.seen !== undefined || typeof request.cursor !== 'string' || request.cursor.length !== 36) {
      throw searchError('bad-request', 'Invalid Project search cursor.')
    }
    seen = pagination.cache.read(request.cursor, pagination.peer, query, archived)
  }
  const { sessionQuery, workspaceRegistry } = getSearchServices?.() ?? {}
  if (typeof sessionQuery?.listSessions !== 'function' || typeof sessionQuery.searchSessions !== 'function'
    || (!workspaceRegistry && archived !== 'include')) {
    throw searchError('unavailable', 'DSH session search is unavailable.')
  }

  const visible = await sessionQuery.listSessions(signal)
  signal.throwIfAborted()
  const excluded = new Set([...readOwnedSessionIds(), ...seen])
  const archiveIds = new Set(workspaceRegistry?.archivedSessionIds)
  const projects = visible
    .filter(({ header }) => header.cwd !== undefined && !excluded.has(header.id)
      && (archived === 'include' || archiveIds.has(header.id) === (archived === 'only')))
    .map(({ header }) => header.id)
  if (projects.length === 0) return { items: [], hasMore: false, available: true, complete: true }

  const windowSize = expanded ? EXPANDED_RESULT_LIMIT : RESULT_LIMIT
  const budget = { remaining: PROVIDER_CALL_LIMIT, pageSize: windowSize + 1 }
  const collect = ids => collectMatches(sessionQuery, query, ids, signal, budget, windowSize)
  let matches
  try {
    if (projects.length <= PROJECT_ID_FILTER_LIMIT) {
      matches = await collect(projects)
    } else {
      // Rank a bounded set of each batch's top hits together on the Host.
      const candidates = []
      for (let start = 0; start < projects.length; start += PROJECT_ID_FILTER_LIMIT) {
        const batch = await collect(projects.slice(start, start + PROJECT_ID_FILTER_LIMIT))
        for (const { sessionId } of batch) candidates.push(sessionId)
      }
      matches = candidates.length === 0 ? [] : await collect(candidates)
    }
  } catch (error) {
    signal.throwIfAborted()
    if (error?.code === 'SESSION_QUERY_SEARCH_DISABLED') {
      return { items: [], hasMore: false, available: false, complete: true }
    }
    if (error?.code === 'SESSION_QUERY_ABORTED') {
      throw searchError('unavailable', 'DSH session search is unavailable.', error)
    }
    throw error
  }
  signal.throwIfAborted()
  // Ownership can change while an index read is in flight. The subscribed
  // sidebar will rerun the query with its new ownership view.
  const currentOwned = new Set(readOwnedSessionIds())
  if (matches.some(({ sessionId }) => currentOwned.has(sessionId))) {
    throw searchError('stale', 'Bot session ownership changed during search.')
  }
  const items = matches.slice(0, windowSize)
  const hasMore = matches.length > windowSize
  const cursor = hasMore && pagination
    ? pagination.cache.write(pagination.peer, query, archived, [...new Set([...seen, ...items.map(hit => hit.sessionId)])])
    : undefined
  return { items, hasMore, available: true, complete: true, ...(cursor === undefined ? {} : { cursor }) }
}
