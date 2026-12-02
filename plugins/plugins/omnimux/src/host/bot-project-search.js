// Match the pinned DSH session.search wire bounds. DSH still owns matching,
// ranking, snippets, and cursor generations through sessionQuery.
const RESULT_LIMIT = 20
const QUERY_LIMIT = 500
const SNIPPET_LIMIT = 240
const PROVIDER_CALL_LIMIT = 100
// Pinned SQLite allows 32,766 bindings, 15 of which are used by this query
// for full-text matching, message types, surface, limit, and offset.
const PROJECT_ID_FILTER_LIMIT = 32_766 - 15
const MESSAGE_TYPES = ['user/message', 'assistant/message']

function searchError(code, message, cause) {
  return Object.assign(new Error(message, { cause }), { code })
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

async function collectMatches(provider, query, ids, signal, budget) {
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
        matches.set(header.id, { sessionId: header.id, snippet: limitSnippet(bestMatch.snippet) })
        if (matches.size > RESULT_LIMIT) return [...matches.values()]
      }
    }
    if (page.nextCursor === undefined) return [...matches.values()]
    cursor = page.nextCursor
    cursors.add(cursor)
  }
  throw searchError('unavailable', 'DSH session search exceeded its provider call budget.')
}

/** Scoped adapter for the native WorkspaceBrowser content search. */
export async function searchProjectSessions(input, { getSessionQuery, readOwnedSessionIds, signal }) {
  const query = typeof input === 'string' ? input.trim() : ''
  if (query.length === 0 || query.length > QUERY_LIMIT || query.includes('\0')) {
    throw searchError('bad-request', 'Invalid session search query.')
  }
  signal.throwIfAborted()
  const provider = getSessionQuery?.()
  if (typeof provider?.listSessions !== 'function' || typeof provider.searchSessions !== 'function') {
    throw searchError('unavailable', 'DSH session search is unavailable.')
  }
  const visible = await provider.listSessions(signal)
  signal.throwIfAborted()
  const owned = new Set(readOwnedSessionIds())
  const projects = visible.filter(({ header }) => header.cwd !== undefined && !owned.has(header.id))
    .map(({ header }) => header.id)
  if (projects.length === 0) return { items: [], hasMore: false }

  const budget = { remaining: PROVIDER_CALL_LIMIT, pageSize: RESULT_LIMIT + 1 }
  const collect = ids => collectMatches(provider, query, ids, signal, budget)
  let matches
  try {
    if (projects.length <= PROJECT_ID_FILTER_LIMIT) {
      matches = await collect(projects)
    } else {
      // At the SQLite binding ceiling, take the top 21 from each disjoint
      // batch. A lower-ranked Session cannot be in the combined top 21.
      // DSH ranks the union, so we never reproduce its scoring rules.
      const candidates = []
      for (let start = 0; start < projects.length; start += PROJECT_ID_FILTER_LIMIT) {
        const batch = await collect(projects.slice(start, start + PROJECT_ID_FILTER_LIMIT))
        candidates.push(...batch.map(hit => hit.sessionId))
      }
      matches = candidates.length === 0 ? [] : await collect(candidates)
    }
  } catch (error) {
    if (error?.code === 'SESSION_QUERY_SEARCH_DISABLED' || error?.code === 'SESSION_QUERY_ABORTED') {
      throw searchError('unavailable', 'DSH session search is unavailable.', error)
    }
    throw error
  }
  signal.throwIfAborted()
  // Ownership may change during an indexed read. The subscribed browser will
  // reissue the query when that projection updates.
  const currentOwned = new Set(readOwnedSessionIds())
  if (matches.some(({ sessionId }) => currentOwned.has(sessionId))) {
    throw searchError('stale', 'Bot session ownership changed during search.')
  }
  return { items: matches.slice(0, RESULT_LIMIT), hasMore: matches.length > RESULT_LIMIT }
}
