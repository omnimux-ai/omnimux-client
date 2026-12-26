import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createProjectSearchContinuations, searchProjectSessions } from './bot-project-search.js'

const signal = new AbortController().signal
const record = id => ({ header: { id, cwd: '/project' } })
const hit = id => ({
  ...record(id), bestMatch: { sessionId: id, snippet: id, surface: 'current', type: 'user/message' },
})
const result = id => ({ sessionId: id, snippet: id })
const providerError = code => Object.assign(new Error(code), { code })

async function search(provider, readOwnedSessionIds = () => []) {
  const { items, hasMore } = await searchProjectSessions({ query: 'marker', archived: 'include' }, {
    getSearchServices: () => ({ sessionQuery: provider }), readOwnedSessionIds, signal,
  })
  return { items: items.map(({ sessionId, snippet }) => ({ sessionId, snippet })), hasMore }
}

test('a corpus above the SQLite binding limit still uses a Project allowlist and DSH ranking', async () => {
  const projectIds = Array.from({ length: 32_750 }, (_, index) => `unmatched-${index}`)
    .concat('project-a', 'project-b', 'project-c')
  const ranked = ['bot', 'project-c', 'project-a', 'project-b']
  const lengths = []
  const response = await search({
    async listSessions() { return ['bot', ...projectIds].map(record) },
    async searchSessions({ sessionFilters, limit }) {
      const allowed = new Set(sessionFilters[0].values)
      lengths.push(allowed.size)
      assert.equal(allowed.has('bot'), false)
      return { items: ranked.filter(id => allowed.has(id)).slice(0, limit).map(hit) }
    },
  }, () => ['bot'])
  assert.deepEqual(lengths, [32_751, 2, 3])
  assert.deepEqual(response, { items: ranked.slice(1).map(result), hasMore: false })
})

test('handles a smaller provider page size and discards hits from a stale cursor generation', async () => {
  const ids = Array.from({ length: 22 }, (_, index) => `project-${index}`)
  const calls = []
  const response = await search({
    async listSessions() { return ['stale', ...ids].map(record) },
    async searchSessions({ limit, cursor }) {
      calls.push({ limit, cursor })
      if (limit > 10) throw providerError('SESSION_QUERY_INVALID_LIMIT')
      if (calls.length === 2) return { items: [hit('stale')], nextCursor: 'old' }
      if (cursor === 'old') throw providerError('SESSION_QUERY_STALE_CURSOR')
      const offset = Number(cursor ?? 0)
      return { items: ids.slice(offset, offset + limit).map(hit), nextCursor: String(offset + limit) }
    },
  })
  assert.deepEqual(calls, [
    { limit: 21, cursor: undefined }, { limit: 10, cursor: undefined }, { limit: 10, cursor: 'old' },
    { limit: 10, cursor: undefined }, { limit: 10, cursor: '10' }, { limit: 10, cursor: '20' },
  ])
  assert.deepEqual(response, { items: ids.slice(0, 20).map(result), hasMore: true })
})

test('fails at the native provider work budget if pages cannot finish', async () => {
  let calls = 0
  await assert.rejects(search({
    async listSessions() { return [record('project')] },
    async searchSessions() { return { items: [], nextCursor: String(++calls) } },
  }), { code: 'unavailable' })
  assert.equal(calls, 100)
})

test('does not return a snippet from a session that became Bot-owned during search', async () => {
  const owners = []
  await assert.rejects(search({
    async listSessions() { return [record('project')] },
    async searchSessions() {
      owners.push('project')
      return { items: [hit('project')] }
    },
  }, () => owners), { code: 'stale' })
})

test('excludes group member sessions (room.sessions & room.segments) listed in ownedSessionIds from project search', async () => {
  const response = await search({
    async listSessions() {
      return [record('bot-room-m1'), record('bot-room-seg-1'), record('project-visible')]
    },
    async searchSessions({ sessionFilters }) {
      const allowed = new Set(sessionFilters[0].values)
      assert.equal(allowed.has('bot-room-m1'), false)
      assert.equal(allowed.has('bot-room-seg-1'), false)
      assert.equal(allowed.has('project-visible'), true)
      return { items: [hit('project-visible')] }
    },
  }, () => ['bot-room-m1', 'bot-room-seg-1'])
  assert.deepEqual(response, { items: [result('project-visible')], hasMore: false })
})

test('excludes deleted private Bot sessionIds (privateArchives) until archive is released from ownedSessionIds', async () => {
  const archivedSessions = ['priv-fg-1', 'priv-task-1']
  let ownedIds = [...archivedSessions]
  const provider = {
    async listSessions() {
      return [record('priv-fg-1'), record('priv-task-1'), record('project-open')]
    },
    async searchSessions({ sessionFilters }) {
      const allowed = new Set(sessionFilters[0].values)
      return { items: [...allowed].map(hit) }
    },
  }

  const whileArchived = await search(provider, () => ownedIds)
  assert.deepEqual(whileArchived, { items: [result('project-open')], hasMore: false })

  // After double-confirmed archive release removes sessionIds from ownedSessionIds:
  ownedIds = []
  const afterRelease = await search(provider, () => ownedIds)
  assert.deepEqual(afterRelease.items.map(i => i.sessionId), ['priv-fg-1', 'priv-task-1', 'project-open'])
})

test('Alpha requests keep only current messages within the selected archive scope and skip previously shown IDs', async () => {
  const ids = ['shown', 'archived', 'private', 'active', 'shadowed']
  const readOwnedSessionIds = () => ['private']
  const provider = {
    async listSessions() { return ids.map(record) },
    async searchSessions({ sessionFilters, eventFilters, limit }) {
      assert.deepEqual(sessionFilters, [{ kind: 'id', values: ['archived', 'shadowed'] }])
      assert.deepEqual(eventFilters, [
        { kind: 'type', values: ['user/message', 'assistant/message'] },
        { kind: 'surface', values: ['current'] },
      ])
      assert.equal(limit, 101)
      const superseded = hit('shadowed')
      superseded.bestMatch.surface = 'shadowed'
      return { items: [superseded, hit('archived')] }
    },
  }
  const response = await searchProjectSessions({
    query: 'marker', archived: 'only', seen: ['shown'], expanded: true,
  }, {
    getSearchServices: () => ({
      sessionQuery: provider,
      workspaceRegistry: { archivedSessionIds: ['shown', 'archived', 'private', 'shadowed'] },
    }),
    readOwnedSessionIds,
    signal,
  })
  assert.deepEqual(response, {
    available: true, complete: true, hasMore: false,
    items: [{ sessionId: 'archived', field: 'prompt', snippet: 'archived', highlights: [] }],
  })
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
