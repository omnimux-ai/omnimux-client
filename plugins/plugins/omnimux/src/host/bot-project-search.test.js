import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createProjectSearchContinuations, searchProjectSessions } from './bot-project-search.js'

const signal = new AbortController().signal
const record = id => ({ header: { id, cwd: '/project' } })
const hit = (id, { seq = 3, field = 'prompt', snippet = id } = {}) => ({
  sessionId: id, match: { seq, field, snippet, time: seq * 10, highlights: [] },
})
const result = id => ({ sessionId: id, snippet: id })

function services(ids, {
  ranked = ids, maxLimit = 100, stream, traceEvent, searchSession, archivedSessionIds = [],
} = {}) {
  return {
    sessionQuery: {
      async listSessions() { return ids.map(record) },
      async searchSessions() { throw new Error('Legacy index is disabled') },
      async traceEvent({ sessionId, seq }, signal) {
        if (traceEvent) return traceEvent({ sessionId, seq }, signal)
        return { target: { sessionId, seq, type: 'user/message', time: seq * 10, surface: 'current' } }
      },
    },
    sessionSearch: {
      capabilities() { return { enabled: true, maxLimit } },
      async *stream(input, options) {
        if (stream) {
          yield* stream(input, options)
          return
        }
        const allowed = new Set(input.includeSessionIds)
        const candidates = ranked.filter(id => allowed.has(id))
        yield { type: 'matches', items: candidates.slice(0, input.limit).map(id => hit(id)) }
        yield { type: 'done', complete: true, hasMore: candidates.length > input.limit }
      },
      async searchSession(input, options) {
        if (searchSession) return searchSession(input, options)
        return { sessionId: input.sessionId, items: [], hasMore: false, complete: true }
      },
    },
    workspaceRegistry: { archivedSessionIds },
  }
}

async function search(provider, readOwnedSessionIds = () => []) {
  const { items, hasMore } = await searchProjectSessions({ query: 'marker', archived: 'include' }, {
    getSearchServices: () => provider, readOwnedSessionIds, signal,
  })
  return { items: items.map(({ sessionId, snippet }) => ({ sessionId, snippet })), hasMore }
}

test('a corpus above the SQLite binding limit still uses a Project allowlist and DSH ranking', async () => {
  const projectIds = Array.from({ length: 32_750 }, (_, index) => `unmatched-${index}`)
    .concat('project-a', 'project-b', 'project-c')
  const ranked = ['bot', 'project-c', 'project-a', 'project-b']
  const response = await search(services(['bot', ...projectIds], {
    async *stream({ includeSessionIds, limit }) {
      const allowed = new Set(includeSessionIds)
      assert.equal(allowed.size, projectIds.length)
      assert.equal(allowed.has('bot'), false)
      yield { type: 'matches', items: ranked.filter(id => allowed.has(id)).slice(0, limit).map(id => hit(id)) }
      yield { type: 'done', complete: true, hasMore: false }
    },
  }), () => ['bot'])
  assert.deepEqual(response, { items: ranked.slice(1).map(result), hasMore: false })
})

test('handles a smaller provider page size and fetches enough ranked current matches', async () => {
  const ids = Array.from({ length: 22 }, (_, index) => `project-${index}`)
  const calls = []
  const response = await search(services(['shadowed', ...ids], {
    maxLimit: 10,
    async *stream({ includeSessionIds, limit }, { continuation }) {
      calls.push({ size: includeSessionIds.length, limit, continuation })
      yield { type: 'matches', items: includeSessionIds.slice(0, limit).map(id => hit(id)) }
      yield { type: 'done', complete: true, hasMore: includeSessionIds.length > limit }
    },
    async traceEvent({ sessionId, seq }) {
      const surface = sessionId === 'shadowed' ? 'shadowed' : 'current'
      return { target: { sessionId, seq, type: 'user/message', time: seq * 10, surface } }
    },
  }))
  assert.deepEqual(calls, [
    { size: 23, limit: 10, continuation: false },
    { size: 13, limit: 10, continuation: true },
    { size: 3, limit: 10, continuation: true },
  ])
  assert.deepEqual(response, { items: ids.slice(0, 20).map(result), hasMore: true })
})

test('fails at the native provider work budget if pages cannot finish', async () => {
  const ids = Array.from({ length: 1_050 }, (_, index) => `shadowed-${index}`)
  let streamCalls = 0
  let traceCalls = 0
  let withinCalls = 0
  const provider = services(ids, {
    async *stream({ includeSessionIds, limit }) {
      streamCalls += 1
      yield { type: 'matches', items: includeSessionIds.slice(0, limit).map(id => hit(id)) }
      yield { type: 'done', complete: true, hasMore: includeSessionIds.length > limit }
    },
    async traceEvent({ sessionId, seq }) {
      traceCalls += 1
      return { target: { sessionId, seq, type: 'user/message', time: seq * 10, surface: 'shadowed' } }
    },
    async searchSession({ sessionId }) {
      withinCalls += 1
      return { sessionId, items: [], hasMore: false, complete: true }
    },
  })
  await assert.rejects(search(provider), { code: 'unavailable' })
  assert.equal(streamCalls + traceCalls + withinCalls, 1_000)
})

test('does not return a snippet from a session that became Bot-owned during search', async () => {
  const owners = []
  await assert.rejects(search(services(['project'], {
    async *stream() {
      owners.push('project')
      yield { type: 'matches', items: [hit('project')] }
      yield { type: 'done', complete: true, hasMore: false }
    },
  }), () => owners), { code: 'stale' })
})

test('a rewind is rechecked when its archived source becomes Bot-owned during ranking', async () => {
  const owners = []
  const provider = services([], {
    archivedSessionIds: ['source'],
    async *stream({ includeSessionIds }) {
      assert.deepEqual(includeSessionIds, ['rewind'])
      owners.push('source')
      yield { type: 'matches', items: [hit('rewind')] }
      yield { type: 'done', complete: true, hasMore: false }
    },
  })
  provider.sessionQuery.listSessions = async () => [
    { header: { id: 'rewind', cwd: '/project', origin: 'rewind', parentSession: 'source' } },
    record('source'),
  ]
  await assert.rejects(searchProjectSessions({ query: 'marker', archived: 'exclude' }, {
    getSearchServices: () => provider, readOwnedSessionIds: () => owners, signal,
  }), { code: 'stale' })
})

test('excludes group member sessions (room.sessions & room.segments) listed in ownedSessionIds from project search', async () => {
  const ids = ['bot-room-m1', 'bot-room-seg-1', 'project-visible']
  const response = await search(services(ids, {
    async *stream({ includeSessionIds }) {
      assert.deepEqual(includeSessionIds, ['project-visible'])
      yield { type: 'matches', items: [hit('project-visible')] }
      yield { type: 'done', complete: true, hasMore: false }
    },
  }), () => ['bot-room-m1', 'bot-room-seg-1'])
  assert.deepEqual(response, { items: [result('project-visible')], hasMore: false })
})

test('excludes deleted private Bot sessionIds (privateArchives) until archive is released from ownedSessionIds', async () => {
  const archivedSessions = ['priv-fg-1', 'priv-task-1']
  let ownedIds = [...archivedSessions]
  const provider = services(['priv-fg-1', 'priv-task-1', 'project-open'])

  const whileArchived = await search(provider, () => ownedIds)
  assert.deepEqual(whileArchived, { items: [result('project-open')], hasMore: false })

  ownedIds = []
  const afterRelease = await search(provider, () => ownedIds)
  assert.deepEqual(afterRelease.items.map(i => i.sessionId), ['priv-fg-1', 'priv-task-1', 'project-open'])
})

test('Alpha requests keep only current messages within the selected archive scope and skip previously shown IDs', async () => {
  const ids = ['shown', 'archived', 'private', 'active', 'shadowed']
  const provider = services(ids, {
    maxLimit: 200,
    archivedSessionIds: ['shown', 'archived', 'private', 'shadowed'],
    async *stream({ includeSessionIds, fields, limit }) {
      assert.deepEqual(includeSessionIds, ['archived', 'shadowed'])
      assert.deepEqual(fields, ['prompt', 'response'])
      assert.equal(limit, 101)
      yield { type: 'matches', items: [hit('shadowed'), hit('archived')] }
      yield { type: 'done', complete: false, hasMore: false, progress: { state: 'indexing', indexedSessions: 4 } }
    },
    async traceEvent({ sessionId, seq }) {
      const surface = sessionId === 'shadowed' ? 'shadowed' : 'current'
      return { target: { sessionId, seq, type: 'user/message', time: seq * 10, surface } }
    },
  })
  const response = await searchProjectSessions({
    query: 'marker', archived: 'only', seen: ['shown'], expanded: true,
  }, {
    getSearchServices: () => provider,
    readOwnedSessionIds: () => ['private'],
    signal,
  })
  assert.deepEqual(response, {
    available: true, complete: false, hasMore: false, progress: { state: 'indexing' },
    items: [{ sessionId: 'archived', field: 'prompt', snippet: 'archived', highlights: [] }],
  })
})

test('uses a different matching current message when the top indexed event was replaced', async () => {
  const response = await search(services(['project'], {
    async traceEvent({ sessionId, seq }, readSignal) {
      assert.equal(readSignal, signal)
      const surface = seq === 3 ? 'shadowed' : 'current'
      const type = seq === 3 ? 'user/message' : 'assistant/message'
      return { target: { sessionId, seq, type, time: seq * 10, surface } }
    },
    async searchSession(input, options) {
      assert.deepEqual(input, { sessionId: 'project', query: 'marker', fields: ['prompt', 'response'], limit: 100 })
      assert.equal(options.signal, signal)
      return {
        sessionId: 'project', complete: true, hasMore: false,
        items: [
          hit('project').match,
          hit('project', { seq: 7, field: 'response', snippet: 'current marker' }).match,
        ],
      }
    },
  }))
  assert.deepEqual(response, { items: [{ sessionId: 'project', snippet: 'current marker' }], hasMore: false })
})

test('an incomplete candidate window fails without silently dropping a potentially visible match', async () => {
  const provider = services(['project'], {
    async traceEvent({ sessionId, seq }) {
      return { target: { sessionId, seq, type: 'user/message', time: seq * 10, surface: 'shadowed' } }
    },
    async searchSession({ sessionId }) {
      return { sessionId, items: [], hasMore: true, complete: true }
    },
  })
  await assert.rejects(search(provider), { code: 'unavailable' })
})

test('continuation references expire, evict oldest inactive windows, and can be cleared', () => {
  let now = 0
  const cache = createProjectSearchContinuations(() => now)
  const peer = {}
  const initial = cache.write(peer, 'marker', 'exclude', ['a'])
  assert.deepEqual(cache.read(initial, peer, 'marker', 'exclude'), ['a'])
  let recent
  for (let position = 0; position < 32; position += 1) {
    recent = cache.write(peer, 'marker', 'exclude', [`later-${position}`])
  }
  assert.throws(() => cache.read(initial, peer, 'marker', 'exclude'), { code: 'stale' })
  assert.deepEqual(cache.read(recent, peer, 'marker', 'exclude'), ['later-31'])
  now = 15 * 60 * 1000
  assert.throws(() => cache.read(recent, peer, 'marker', 'exclude'), { code: 'stale' })
  const active = cache.write(peer, 'marker', 'exclude', ['b'])
  cache.clear()
  assert.throws(() => cache.read(active, peer, 'marker', 'exclude'), { code: 'stale' })
})

test('search discards only unattributed inherited events, including shorter cuts and later rewinds', async () => {
  const counts = new Map([['fork', 6], ['secondFork', 14], ['rewind', 12], ['shorter', 2], ['ordinaryRewind', 8]])
  const ids = [...counts.keys()]
  const parents = new Map([['rewind', 'fork'], ['shorter', 'rewind'], ['ordinaryRewind', 'project']])
  const firstById = new Map([['fork', 6], ['secondFork', 14], ['rewind', 6]])
  const released = []
  const provider = services(ids, {
    async searchSession({ sessionId, seq }) {
      const first = firstById.get(sessionId)
      assert.deepEqual(seq, { from: first })
      return { sessionId, hasMore: false, items: [
        hit(sessionId, { seq: first - 1, snippet: 'copy' }).match,
        hit(sessionId, { seq: first, snippet: 'new' }).match,
      ] }
    },
  })
  provider.sessionQuery.listSessions = async () => [
    record('project'),
    ...ids.map(id => ({ header: { id, cwd: '/project', isSeeded: true,
      ...(parents.get(id) ? { origin: 'rewind', parentSession: parents.get(id) } : {}) } })),
  ]
  provider.sessionQuery.observeSession = async (id, options) => {
    assert.equal(options.signal, signal)
    assert.equal(options.projectionMode, 'none')
    const observation = new DisposableStack()
    observation.defer(() => released.push(id))
    return Object.assign(observation, { header: { id }, inheritedEventCount: counts.get(id) })
  }
  const { items } = await search(provider)
  assert.deepEqual(items, [
    { sessionId: 'fork', snippet: 'new' },
    { sessionId: 'secondFork', snippet: 'new' },
    { sessionId: 'rewind', snippet: 'new' },
    result('shorter'), result('ordinaryRewind'),
  ])
  assert.deepEqual(released.sort(), ['fork', 'rewind', 'secondFork', 'shorter'])
})

test('does not expose fork history if the inherited cut cannot be verified', async () => {
  const provider = services(['fork'])
  provider.sessionQuery.listSessions = async () => [{ header: { ...record('fork').header, isSeeded: true } }]
  let released = 0
  provider.sessionQuery.observeSession = async id => {
    const observation = new DisposableStack()
    observation.defer(() => { released++ })
    return Object.assign(observation, { header: { id }, inheritedEventCount: -1 })
  }
  await assert.rejects(search(provider), { code: 'unavailable' })
  assert.equal(released, 1)
})
