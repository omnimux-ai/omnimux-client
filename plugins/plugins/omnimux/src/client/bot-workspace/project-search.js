function represents(reference, seen) {
  return reference?.seen.size === seen.size && [...seen].every(id => reference.seen.has(id))
}

/** Keep references for the current search window and the next page. Indexing can refresh the current window. */
export function createProjectSearch() {
  let previous
  return async function* searchProjects(request, signal) {
    const scope = JSON.stringify([request.query, request.archived ?? 'exclude'])
    const seen = new Set(request.seen)
    const reference = previous?.scope === scope
      ? [previous.current, previous.next].find(candidate => represents(candidate, seen))
      : undefined
    const transport = { ...request }
    if (reference) {
      delete transport.seen
      transport.cursor = reference.cursor
    }

    const response = await fetch('/omnimux/bots', {
      method: 'POST', credentials: 'same-origin', redirect: 'error', signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'searchProjects', request: transport }),
    })
    signal.throwIfAborted()
    if (response.status === 503) {
      yield { type: 'done', hasMore: false, available: false, complete: true }
      return
    }
    if (!response.ok) throw new Error('Project content search failed.')
    const { ok, result } = await response.json()
    signal.throwIfAborted()
    if (ok !== true || !Array.isArray(result?.items) || typeof result.hasMore !== 'boolean'
      || typeof result.available !== 'boolean' || typeof result.complete !== 'boolean'
      || (result.cursor !== undefined && typeof result.cursor !== 'string')) {
      throw new Error('Invalid Project content search response.')
    }
    const { items, hasMore, available, complete, progress, cursor } = result
    previous = {
      scope,
      current: reference,
      next: cursor === undefined ? undefined : { cursor, seen: new Set([...seen, ...items.map(item => item.sessionId)]) },
    }

    if (items.length > 0) yield { type: 'matches', items }
    signal.throwIfAborted()
    yield { type: 'done', hasMore, available, complete, ...(progress === undefined ? {} : { progress }) }
  }
}
