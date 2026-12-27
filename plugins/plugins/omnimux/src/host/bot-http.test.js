import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { registerBotRoutes } from './bot-http.js'
import { createProjectSearch } from '../client/bot-workspace/project-search.js'

const HOST = '127.0.0.1:23567'
const ORIGIN = `http://${HOST}`
const OWNER = { principal: { kind: 'owner' } }

function setup({ getProjectSearchServices, ownedSessionIds = [], handleHttpRequest } = {}) {
  const routes = new Map()
  let unavailable = false
  const requests = []
  const snapshot = { bots: [], ownedSessionIds, blockedSessionIds: [] }
  const dispose = registerBotRoutes({
    register(value) {
      routes.set(`${value.kind}:${value.path}`, value)
      return () => { routes.delete(`${value.kind}:${value.path}`) }
    },
  }, {
    snapshot() {
      if (unavailable) throw Object.assign(new Error('Storage needs recovery'), { code: 'unavailable' })
      return snapshot
    },
    run(input) {
      requests.push(input)
      if (input.action === 'send') throw Object.assign(new Error('Old Session'), { code: 'stale' })
      return { sessionId: 'session-new' }
    },
    ...(handleHttpRequest ? { handleHttpRequest } : {}),
  }, undefined, getProjectSearchServices)
  const route = routes.get('exact:/omnimux/bots')
  const prefixRoute = routes.get('prefix:/omnimux/bots')
  async function request({ method = 'GET', url = '/omnimux/bots', targetRoute = route, headers, chunks = [], peer = OWNER, missingPeer = false, onResponse } = {}) {
    const req = Object.assign(Readable.from(chunks.map(chunk => Buffer.from(chunk))), {
      method, url, headers: { host: HOST, ...headers }, socket: { encrypted: false },
    })
    const res = Object.assign(new EventEmitter(), {
      writeHead(status, fields) { this.status = status; this.headers = fields },
      end(body) { this.writableEnded = true; this.body = JSON.parse(body) },
    })
    onResponse?.(res)
    await targetRoute.handler(req, res, missingPeer ? undefined : peer)
    return res
  }
  function search(query, requestOptions = {}, extra = {}) {
    const { headers, ...options } = requestOptions
    return request({
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
      chunks: [JSON.stringify({ action: 'searchProjects', query, ...extra })],
      ...options,
    })
  }
  return { route, prefixRoute, routes, dispose, request, requests, snapshot, search, closeStorage: () => { unavailable = true } }
}

test('Bot reads require an admitted owner and preserve storage failures', async () => {
  const qa = setup()
  assert.equal(qa.route.auth, 'required')
  assert.equal((await qa.request({ missingPeer: true })).status, 503)
  assert.equal((await qa.request({ peer: { principal: { kind: 'view' } } })).status, 403)
  const valid = await qa.request()
  assert.equal(valid.status, 200)
  assert.equal(valid.headers['cache-control'], 'no-store')
  assert.deepEqual(valid.body, { ok: true, snapshot: qa.snapshot })
  qa.closeStorage()
  const failure = await qa.request()
  assert.equal(failure.status, 503)
  assert.deepEqual(failure.body, { ok: false, code: 'unavailable' })
})

test('Bot mutations reject cross origins and enforce byte caps before calling the runtime', async () => {
  const qa = setup()
  const post = (headers, ...chunks) => qa.request({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, chunks })
  assert.equal((await post({}, '{}')).status, 403)
  assert.equal((await post({ origin: ORIGIN, 'sec-fetch-site': 'same-site' }, '{}')).status, 403)
  assert.equal((await post({ origin: ORIGIN + '/path' }, '{}')).status, 403)
  assert.equal((await post({ origin: ORIGIN, 'content-type': 'text/plain' }, '{}')).status, 415)
  assert.equal((await post({ origin: ORIGIN }, '{')).status, 400)
  const oversized = JSON.stringify({ text: '晴'.repeat(12_000) })
  assert.equal((await post({ origin: ORIGIN, 'content-length': String(Buffer.byteLength(oversized)) }, oversized)).status, 413)
  assert.equal((await post({ origin: ORIGIN }, oversized.slice(0, 8_000), oversized.slice(8_000))).status, 413)
  assert.deepEqual(qa.requests, [])
  const valid = { action: 'createBot', name: 'Test', workspaceId: 'w1', requestId: 'request-1' }
  assert.equal((await post({ origin: ORIGIN }, JSON.stringify(valid))).status, 200)
  assert.deepEqual(qa.requests, [valid])
  const failure = await post({ origin: ORIGIN }, JSON.stringify({ action: 'send' }))
  assert.equal(failure.status, 409)
  assert.deepEqual(failure.body, { ok: false, code: 'stale' })
})

function searchHit(sessionId, snippet, { cwd = '/project', type = 'user/message', surface = 'current' } = {}) {
  const field = type === 'user/message' ? 'prompt' : type === 'assistant/message' ? 'response' : 'tool'
  return {
    header: { id: sessionId, ...(cwd === null ? {} : { cwd }) },
    sessionId, match: { field, seq: 3, time: 10, snippet, highlights: [] }, type, surface,
  }
}

async function* streamProjectHits(hits, { includeSessionIds, fields, limit }) {
  const allowed = new Set(includeSessionIds)
  const visible = hits.filter(({ sessionId, match }) => allowed.has(sessionId) && fields.includes(match.field))
  yield { type: 'matches', items: visible.slice(0, limit) }
  yield { type: 'done', complete: true, hasMore: visible.length > limit }
}

function projectSearchServices(hits, { listed = hits, stream = input => streamProjectHits(hits, input) } = {}) {
  const events = new Map(hits.map(hit => [hit.sessionId, hit]))
  return {
    sessionQuery: {
      async listSessions() { return listed },
      async traceEvent({ sessionId, seq }) {
        const { type, surface, match } = events.get(sessionId)
        assert.equal(seq, match.seq)
        return { target: { sessionId, seq, time: match.time, type, surface } }
      },
    },
    sessionSearch: {
      capabilities() { return { enabled: true, maxLimit: 100 } },
      stream,
      async searchSession({ sessionId }) {
        return { sessionId, items: [events.get(sessionId).match], hasMore: false, complete: true }
      },
    },
    workspaceRegistry: { archivedSessionIds: [] },
  }
}

test('Project search excludes Host Bot ownership before the pinned 20-result cap', async () => {
  const ownedSessionIds = Array.from({ length: 50 }, (_, index) => `bot-${index}`)
  const projects = [searchHit('project-b', 'first'), searchHit('project-a', '🙂'.repeat(241), { type: 'assistant/message' })]
  const hits = [
    ...ownedSessionIds.map(id => searchHit(id, 'Bot-only snippet')),
    searchHit('no-cwd', 'no directory', { cwd: null }),
    searchHit('shadowed', 'replaced text', { surface: 'shadowed' }),
    searchHit('tool', 'tool log', { type: 'tool/result' }),
    searchHit('unlisted', 'not visible to the native list'),
    ...projects,
  ]
  const calls = []
  const qa = setup({
    ownedSessionIds,
    getProjectSearchServices: () => projectSearchServices(hits, {
      listed: hits.filter(hit => hit.header.id !== 'unlisted'),
      stream(input) {
        calls.push(input)
        return streamProjectHits(hits, input)
      },
    }),
  })
  const result = await qa.search('  marker  ', {}, { sessionFilters: [{ kind: 'id', values: ownedSessionIds }], limit: 1 })
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, {
    ok: true,
    result: {
      items: [{ sessionId: 'project-b', snippet: 'first' }, { sessionId: 'project-a', snippet: '🙂'.repeat(240) }],
      hasMore: false,
    },
  })
  assert.deepEqual(calls, [{
    query: 'marker', limit: 21,
    includeSessionIds: ['shadowed', 'tool', 'project-b', 'project-a'],
    fields: ['prompt', 'response'], requireCwd: true, origins: [null, 'rewind'],
  }])
  assert.deepEqual(qa.requests, [])
})

test('Project results omit Bot descendants and side sessions before ranking and returning excerpts', async () => {
  const child = (id, parentSession, origin) => {
    const hit = searchHit(id, 'private excerpt')
    Object.assign(hit.header, { parentSession, origin })
    return hit
  }
  const publicHits = [searchHit('project', 'current'), searchHit('replay', 'ordinary rewind')]
  Object.assign(publicHits[1].header, { origin: 'rewind', parentSession: 'project' })
  const hits = [
    ...Array.from({ length: 25 }, (_, i) => child(`sub-${i}`, 'private', 'subagent')),
    child('side', 'project', 'side'),
    child('private-replay', 'private', 'rewind'),
    child('nested', 'private-replay', 'rewind'),
    child('old-fork', 'nested', undefined),
    child('sub-replay', 'sub-0', 'rewind'),
    child('hidden-parent', 'missing', 'rewind'),
    child('unverified', undefined, 'rewind'),
    child('loop-a', 'loop-b', 'rewind'),
    child('loop-b', 'loop-a', 'rewind'),
    searchHit('private', 'private excerpt'),
    ...publicHits,
  ]
  const calls = []
  const qa = setup({
    ownedSessionIds: ['private'],
    getProjectSearchServices: () => projectSearchServices(hits, {
      stream(input) {
        calls.push(input)
        return streamProjectHits(hits, input)
      },
    }),
  })
  const response = await qa.search('marker')
  assert.equal(response.status, 200)
  assert.deepEqual(response.body.result, {
    items: [{ sessionId: 'project', snippet: 'current' }, { sessionId: 'replay', snippet: 'ordinary rewind' }],
    hasMore: false,
  })
  assert.deepEqual(calls.map(call => call.includeSessionIds), [['project', 'replay']])
  assert.deepEqual(calls[0].origins, [null, 'rewind'])
})

test('the sidebar pages past 720 IDs without lifting the HTTP byte threshold', async t => {
  const ids = Array.from({ length: 1_050 }, (_, index) => `51b75ade-4f55-4c19-b750-${String(index).padStart(20, '0')}`)
  const privateId = ids.at(801)
  const ownedSessionIds = []
  const records = ids.map(id => searchHit(id, 'marker'))
  const qa = setup({
    ownedSessionIds,
    getProjectSearchServices: () => projectSearchServices(records),
  })
  const rawPayload = { action: 'searchProjects', request: { query: 'marker', seen: ids.slice(0, 720), expanded: true } }
  assert.ok(Buffer.byteLength(JSON.stringify(rawPayload)) > 32 * 1024)
  assert.equal((await qa.search(undefined, {}, { request: rawPayload.request })).status, 413)
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/omnimux/bots')
    assert.equal(options.credentials, 'same-origin')
    assert.ok(Buffer.byteLength(options.body) < 256)
    const body = JSON.parse(options.body)
    if (received.length > 0) {
      assert.equal(typeof body.request.cursor, 'string')
      assert.equal(body.request.seen, undefined)
    }
    const response = await qa.search(undefined, {}, { request: body.request })
    return new Response(JSON.stringify(response.body), { status: response.status })
  })
  const search = createProjectSearch()
  const received = []
  let hasMore
  do {
    const request = {
      query: 'marker',
      ...(received.length === 0 ? {} : { seen: received, expanded: true, continuation: true }),
    }
    const frames = await Array.fromAsync(search(request, new AbortController().signal))
    const page = frames.find(frame => frame.type === 'matches')
    for (const { sessionId } of page.items) received.push(sessionId)
    if (received.length === 720) ownedSessionIds.push(privateId)
    hasMore = frames.at(-1).hasMore
  } while (hasMore && received.length <= ids.length)
  assert.deepEqual(received, ids.filter(id => id !== privateId))
  assert.equal(new Set(received).size, received.length)
})

test('a failed provider page publishes neither its partial hits nor a new cursor and can be retried', async () => {
  const ids = Array.from({ length: 105 }, (_, index) => `project-${index}`)
  const hits = ids.map(id => searchHit(id, 'marker'))
  let fail = false
  const qa = setup({
    getProjectSearchServices: () => projectSearchServices(hits, {
      async *stream(input) {
        if (!fail) {
          yield* streamProjectHits(hits, input)
          return
        }
        yield { type: 'matches', items: hits.slice(20, 30) }
        throw new Error('Synthetic provider failure after delivering a partial page')
      },
    }),
  })
  const first = await qa.search(undefined, {}, { request: { query: 'marker' } })
  const { cursor } = first.body.result
  assert.equal(typeof cursor, 'string')
  const request = { query: 'marker', expanded: true, cursor }
  fail = true
  const failure = await qa.search(undefined, {}, { request })
  assert.equal(failure.status, 500)
  assert.deepEqual(failure.body, { ok: false, code: 'internal' })
  fail = false
  const retry = await qa.search(undefined, {}, { request })
  assert.deepEqual(retry.body.result.items.map(({ sessionId }) => sessionId), ids.slice(20))
})

test('Project page references stay within the admitted Peer, query, and archive selection', async () => {
  let reads = 0
  const ids = Array.from({ length: 21 }, (_, index) => `project-${index}`)
  const qa = setup({
    getProjectSearchServices: () => {
      reads += 1
      return projectSearchServices(ids.map(id => searchHit(id, 'marker')))
    },
  })
  function page(request, requestOptions = {}) {
    return qa.search(undefined, requestOptions, { request })
  }
  const first = await page({ query: 'marker' })
  const request = { query: 'marker', cursor: first.body.result.cursor }
  assert.equal(reads, 1)
  for (const denied of [
    await page(request, { peer: { principal: { kind: 'owner' } } }),
    await page({ ...request, query: 'different' }),
    await page({ ...request, archived: 'include' }),
  ]) {
    assert.deepEqual({ status: denied.status, body: denied.body }, { status: 409, body: { ok: false, code: 'stale' } })
  }
  assert.equal((await page(request, { headers: { origin: 'https://different.example' } })).status, 403)
  assert.equal((await page(request, { peer: { principal: { kind: 'read-only' } } })).status, 403)
  assert.equal((await page({ ...request, seen: [] })).status, 400)
  assert.equal(reads, 1)
  const second = await page(request)
  assert.deepEqual(second.body.result.items.map(row => row.sessionId), ids.slice(20))
})

test('the sidebar reuses the current page reference during an indexing refresh', async t => {
  const items = ['a', 'b', 'b', 'c']
  const cursors = ['ref-a', 'ref-ab', 'ref-ab-after-refresh']
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_path, options) => {
    const index = requests.length
    requests.push(JSON.parse(options.body).request)
    const cursor = cursors.at(index)
    return new Response(JSON.stringify({
      ok: true,
      result: {
        items: [{ sessionId: items.at(index) }], available: true, hasMore: cursor !== undefined,
        complete: index !== 1, ...(cursor === undefined ? {} : { cursor }),
      },
    }))
  })
  const search = createProjectSearch()
  const signal = new AbortController().signal
  const initial = { query: 'marker' }
  const second = { ...initial, seen: ['a'], expanded: true, continuation: true }
  for (const request of [initial, second, second, { ...second, seen: ['a', 'b'] }]) {
    await Array.fromAsync(search(request, signal))
  }
  assert.deepEqual(requests, [
    initial,
    { ...initial, cursor: 'ref-a', expanded: true, continuation: true },
    { ...initial, cursor: 'ref-a', expanded: true, continuation: true },
    { ...initial, cursor: 'ref-ab-after-refresh', expanded: true, continuation: true },
  ])
})

test('Project search requires a same-origin owner peer and validates the native query bound', async () => {
  let reads = 0
  const qa = setup({ getProjectSearchServices: () => { reads += 1 } })
  assert.equal((await qa.search('marker', { missingPeer: true })).status, 503)
  assert.equal((await qa.search('marker', { peer: { principal: { kind: 'readonly' } } })).status, 403)
  assert.equal((await qa.search('marker', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  for (const query of [undefined, null, 1, '  ', 'x\0y', '🙂'.repeat(251)]) {
    assert.equal((await qa.search(query)).status, 400)
  }
  assert.equal(reads, 0)
  assert.deepEqual((await qa.search('🙂'.repeat(250))).body, { ok: false, code: 'unavailable' })
  assert.equal(reads, 1)
  assert.deepEqual(qa.requests, [])
})

test('Project search forwards HTTP disconnect and owner revocation to the native provider', async () => {
  for (const abortPeer of [false, true]) {
    const owner = new AbortController()
    const hit = searchHit('project', 'marker')
    let confirmedAbort = false
    let disconnect
    const qa = setup({ getProjectSearchServices: () => projectSearchServices([hit], {
      async *stream(_input, { signal }) {
        await new Promise(resolve => {
          signal.addEventListener('abort', () => { confirmedAbort = true; resolve() }, { once: true })
          if (abortPeer) owner.abort()
          else disconnect()
        })
        yield { type: 'matches', items: [hit] }
        yield { type: 'done', complete: true, hasMore: false }
      },
    }) })
    const response = await qa.search('marker', {
      peer: { ...OWNER, signal: owner.signal },
      onResponse(res) {
        disconnect = () => { res.destroyed = true; res.emit('close') }
      },
    })
    assert.equal(confirmedAbort, true)
    assert.equal(response.status, abortPeer ? 403 : undefined)
    assert.equal(response.listenerCount('close'), 0)
  }
})

test('/omnimux/bots/* subroutes enforce owner auth, sameOrigin, 256KB body limit, and clean disposal', async () => {
  const handled = []
  const qa = setup({
    handleHttpRequest(req) {
      handled.push(req)
      if (req.subpath === 'models') return { models: ['deepseek/deepseek-chat'] }
      if (req.subpath === 'bots/bot-1' && req.method === 'PATCH') return { updated: req.body }
      if (req.subpath === 'bots/bot-1' && req.method === 'DELETE') return { deleted: true }
      return undefined
    },
  })

  assert.equal(qa.prefixRoute.auth, 'required')
  assert.equal(qa.prefixRoute.kind, 'prefix')

  // Auth checks on GET subroutes
  assert.equal((await qa.request({ targetRoute: qa.prefixRoute, url: '/omnimux/bots/models', missingPeer: true })).status, 503)
  assert.equal((await qa.request({ targetRoute: qa.prefixRoute, url: '/omnimux/bots/models', peer: { principal: { kind: 'view' } } })).status, 403)
  assert.equal((await qa.request({ targetRoute: qa.prefixRoute, url: '/omnimux/bots/models', headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)

  // Valid GET subroute
  const modelsRes = await qa.request({ targetRoute: qa.prefixRoute, url: '/omnimux/bots/models?fresh=1' })
  assert.equal(modelsRes.status, 200)
  assert.deepEqual(modelsRes.body, { ok: true, result: { models: ['deepseek/deepseek-chat'] } })
  assert.equal(handled[0].query.fresh, '1')

  // Mutating subroutes enforce sameOrigin and accept >32KB up to 256KB
  assert.equal((await qa.request({
    targetRoute: qa.prefixRoute,
    method: 'PATCH',
    url: '/omnimux/bots/bots/bot-1',
    headers: { 'content-type': 'application/json' },
    chunks: ['{}'],
  })).status, 403)

  const mediumPayload = JSON.stringify({ instructions: 'a'.repeat(48_000) })
  const mediumRes = await qa.request({
    targetRoute: qa.prefixRoute,
    method: 'PATCH',
    url: '/omnimux/bots/bots/bot-1',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    chunks: [mediumPayload],
  })
  assert.equal(mediumRes.status, 200)
  assert.equal(mediumRes.body.result.updated.instructions.length, 48_000)

  const tooBigPayload = JSON.stringify({ instructions: 'b'.repeat(260 * 1024) })
  const tooBigRes = await qa.request({
    targetRoute: qa.prefixRoute,
    method: 'PATCH',
    url: '/omnimux/bots/bots/bot-1',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    chunks: [tooBigPayload],
  })
  assert.equal(tooBigRes.status, 413)

  // DELETE subroute without body
  const delRes = await qa.request({
    targetRoute: qa.prefixRoute,
    method: 'DELETE',
    url: '/omnimux/bots/bots/bot-1',
    headers: { origin: ORIGIN },
  })
  assert.equal(delRes.status, 200)

  // Invalid BotError maps to HTTP 400 rather than 500
  const errQa = setup({
    handleHttpRequest() {
      throw Object.assign(new Error('Malformed URL path parameter.'), { code: 'invalid' })
    },
  })
  const badUrlRes = await errQa.request({
    targetRoute: errQa.prefixRoute,
    method: 'PATCH',
    url: '/omnimux/bots/bots/%ZZ',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    chunks: ['{}'],
  })
  assert.equal(badUrlRes.status, 400)
  assert.deepEqual(badUrlRes.body, { ok: false, code: 'invalid' })
  assert.deepEqual(delRes.body, { ok: true, result: { deleted: true } })

  // Unknown subroute returns 404
  const notFoundRes = await qa.request({ targetRoute: qa.prefixRoute, url: '/omnimux/bots/unknown' })
  assert.equal(notFoundRes.status, 404)

  // Combined disposer removes both registrations
  assert.equal(qa.routes.size, 2)
  qa.dispose()
  assert.equal(qa.routes.size, 0)
})

test('M3 group chat subroutes (/room-rows, /groups/*) forward cleanly via handleHttpRequest', async () => {
  const seen = []
  const qa = setup({
    handleHttpRequest({ method, subpath, query, body }) {
      seen.push({ method, subpath, query, body })
      return { ok: true, subpath, query, body }
    },
  })

  const roomRowsRes = await qa.request({
    targetRoute: qa.prefixRoute,
    method: 'GET',
    url: '/omnimux/bots/room-rows?roomId=room-1&beforeSeq=50',
  })
  assert.equal(roomRowsRes.status, 200)
  assert.equal(roomRowsRes.body.result.subpath, 'room-rows')
  assert.deepEqual(roomRowsRes.body.result.query, { roomId: 'room-1', beforeSeq: '50' })

  const createGroupRes = await qa.request({
    targetRoute: qa.prefixRoute,
    method: 'POST',
    url: '/omnimux/bots/groups',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    chunks: [JSON.stringify({ name: 'Squad', members: ['b1', 'b2'] })],
  })
  assert.equal(createGroupRes.status, 200)
  assert.equal(createGroupRes.body.result.subpath, 'groups')

  const postGroupRes = await qa.request({
    targetRoute: qa.prefixRoute,
    method: 'POST',
    url: '/omnimux/bots/groups/room-1/post',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    chunks: [JSON.stringify({ text: 'Hello group' })],
  })
  assert.equal(postGroupRes.status, 200)
  assert.equal(postGroupRes.body.result.subpath, 'groups/room-1/post')
  assert.equal(seen.length, 3)
  qa.dispose()
})

test('Bot HTTP maps not_found -> 404 and readonly -> 409 instead of 500 internal', async () => {
  const errQa = setup({
    handleHttpRequest({ subpath }) {
      if (subpath === 'groups/missing') {
        throw Object.assign(new Error('Group missing'), { code: 'not_found' })
      }
      if (subpath === 'groups/ro') {
        throw Object.assign(new Error('Read-only'), { code: 'readonly' })
      }
      throw Object.assign(new Error('Not found'), { code: 'not-found' })
    },
  })
  const r1 = await errQa.request({ targetRoute: errQa.prefixRoute, url: '/omnimux/bots/groups/missing' })
  assert.equal(r1.status, 404)
  assert.equal(r1.body.code, 'not_found')

  const r2 = await errQa.request({ targetRoute: errQa.prefixRoute, url: '/omnimux/bots/groups/ro' })
  assert.equal(r2.status, 409)
  assert.equal(r2.body.code, 'readonly')

  const r3 = await errQa.request({ targetRoute: errQa.prefixRoute, url: '/omnimux/bots/groups/other' })
  assert.equal(r3.status, 404)
  assert.equal(r3.body.code, 'not-found')
  errQa.dispose()
})

test('M4 memory subroutes (/memory, /memory/*) and memory/* status mappings route cleanly via Bot HTTP', async () => {
  const seen = []
  const qa = setup({
    handleHttpRequest({ method, subpath, query, body }) {
      seen.push({ method, subpath, query, body })
      if (subpath === 'memory/refused') throw Object.assign(new Error('Refused'), { code: 'memory/refused' })
      if (subpath === 'memory/denied') throw Object.assign(new Error('Denied'), { code: 'memory/denied' })
      if (subpath === 'memory/gone') throw Object.assign(new Error('Gone'), { code: 'memory/bot-gone' })
      if (subpath === 'memory/recent') throw Object.assign(new Error('Recent removal'), { code: 'memory/recent-removal' })
      if (subpath === 'memory/failed') throw Object.assign(new Error('Failed'), { code: 'memory/failed' })
      return { ok: true, subpath, query, body }
    },
  })

  const viewRes = await qa.request({
    targetRoute: qa.prefixRoute,
    method: 'GET',
    url: '/omnimux/bots/memory?botId=b1&summarize=1',
  })
  assert.equal(viewRes.status, 200)
  assert.equal(viewRes.body.result.subpath, 'memory')
  assert.deepEqual(viewRes.body.result.query, { botId: 'b1', summarize: '1' })

  const addRes = await qa.request({
    targetRoute: qa.prefixRoute,
    method: 'POST',
    url: '/omnimux/bots/memory/add',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    chunks: [JSON.stringify({ botId: 'b1', text: 'Remember CI checks' })],
  })
  assert.equal(addRes.status, 200)
  assert.equal(addRes.body.result.subpath, 'memory/add')

  const r400 = await qa.request({ targetRoute: qa.prefixRoute, method: 'POST', url: '/omnimux/bots/memory/refused', headers: { origin: ORIGIN, 'content-type': 'application/json' }, chunks: ['{}'] })
  assert.equal(r400.status, 400)
  const r403 = await qa.request({ targetRoute: qa.prefixRoute, method: 'POST', url: '/omnimux/bots/memory/denied', headers: { origin: ORIGIN, 'content-type': 'application/json' }, chunks: ['{}'] })
  assert.equal(r403.status, 403)
  const r404 = await qa.request({ targetRoute: qa.prefixRoute, method: 'POST', url: '/omnimux/bots/memory/gone', headers: { origin: ORIGIN, 'content-type': 'application/json' }, chunks: ['{}'] })
  assert.equal(r404.status, 404)
  const r409 = await qa.request({ targetRoute: qa.prefixRoute, method: 'POST', url: '/omnimux/bots/memory/recent', headers: { origin: ORIGIN, 'content-type': 'application/json' }, chunks: ['{}'] })
  assert.equal(r409.status, 409)
  const r503 = await qa.request({ targetRoute: qa.prefixRoute, method: 'POST', url: '/omnimux/bots/memory/failed', headers: { origin: ORIGIN, 'content-type': 'application/json' }, chunks: ['{}'] })
  assert.equal(r503.status, 503)
  assert.equal(seen.length, 7)
  qa.dispose()
})

test('M5 SM2 private-archives subroutes enforce owner auth, sameOrigin, confirmed release, and private toggle', async () => {
  const archives = [
    { id: 'arch-1', name: 'Vault', workDir: '/vault', archivedAt: 1000 },
  ]
  const seen = []
  const qa = setup({
    handleHttpRequest({ method, subpath, body }) {
      seen.push({ method, subpath, body })
      if (body?.failWith) {
        throw Object.assign(new Error(`Simulated ${body.failWith}`), { code: body.failWith })
      }
      if (method === 'GET' && subpath === 'private-archives') {
        return { archives: [...archives] }
      }
      if (method === 'PATCH' && subpath === 'bots/bot-1') {
        return { bot: { id: 'bot-1', private: body?.private === true } }
      }
      const rel = /^private-archives\/([^/]+)\/release$/.exec(subpath)
      if (method === 'POST' && rel) {
        if (body?.confirmed !== true) {
          throw Object.assign(new Error('Confirmation required'), { code: 'forbidden' })
        }
        const idx = archives.findIndex(a => a.id === rel[1])
        if (idx === -1) {
          throw Object.assign(new Error('Not found'), { code: 'not-found' })
        }
        const [removed] = archives.splice(idx, 1)
        return { releasedId: removed.id, archive: removed }
      }
      return undefined
    },
  })

  // Unauthenticated / non-owner / cross-origin checks
  assert.equal((await qa.request({ targetRoute: qa.prefixRoute, url: '/omnimux/bots/private-archives', missingPeer: true })).status, 503)
  assert.equal((await qa.request({ targetRoute: qa.prefixRoute, url: '/omnimux/bots/private-archives', peer: { principal: { kind: 'view' } } })).status, 403)
  assert.equal((await qa.request({
    targetRoute: qa.prefixRoute,
    method: 'POST',
    url: '/omnimux/bots/private-archives/arch-1/release',
    headers: { 'content-type': 'application/json' },
    chunks: [JSON.stringify({ confirmed: true })],
  })).status, 403)

  // GET /private-archives returns redacted archive list
  const listRes = await qa.request({ targetRoute: qa.prefixRoute, url: '/omnimux/bots/private-archives' })
  assert.equal(listRes.status, 200)
  assert.deepEqual(listRes.body, { ok: true, result: { archives: [{ id: 'arch-1', name: 'Vault', workDir: '/vault', archivedAt: 1000 }] } })

  // PATCH bots/:id toggles private via sameOrigin owner HTTP
  const toggleRes = await qa.request({
    targetRoute: qa.prefixRoute,
    method: 'PATCH',
    url: '/omnimux/bots/bots/bot-1',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    chunks: [JSON.stringify({ private: true })],
  })
  assert.equal(toggleRes.status, 200)
  assert.equal(toggleRes.body.result.bot.private, true)

  // POST release requires confirmed: true (403), missing returns 404, confirmed returns 200
  const unconfirmed = await qa.request({
    targetRoute: qa.prefixRoute,
    method: 'POST',
    url: '/omnimux/bots/private-archives/arch-1/release',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    chunks: [JSON.stringify({ confirmed: false })],
  })
  assert.equal(unconfirmed.status, 403)

  const missing = await qa.request({
    targetRoute: qa.prefixRoute,
    method: 'POST',
    url: '/omnimux/bots/private-archives/missing-id/release',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    chunks: [JSON.stringify({ confirmed: true })],
  })
  assert.equal(missing.status, 404)

  const released = await qa.request({
    targetRoute: qa.prefixRoute,
    method: 'POST',
    url: '/omnimux/bots/private-archives/arch-1/release',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    chunks: [JSON.stringify({ confirmed: true })],
  })
  assert.equal(released.status, 200)
  assert.equal(released.body.result.releasedId, 'arch-1')
  assert.equal(seen.length, 5)

  // Verify M6 local-agent & timeout HTTP status mappings
  for (const [code, expected] of [
    ['local-agent/invalid', 400],
    ['local-agent/forbidden', 403],
    ['local-agent/not-found', 404],
    ['local-agent/conflict', 409],
    ['local-agent/busy', 409],
    ['local-agent/unavailable', 503],
    ['timeout', 504],
  ]) {
    const errRes = await qa.request({
      targetRoute: qa.prefixRoute,
      method: 'POST',
      url: '/omnimux/bots/bots/bot-1',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      chunks: [JSON.stringify({ failWith: code })],
    })
    assert.equal(errRes.status, expected)
  }
  qa.dispose()
})

test('requestError forwards structured details on known Bot errors but omits them on internal errors', async () => {
  const routes = new Map()
  let nextErr
  const dispose = registerBotRoutes({
    register(value) {
      routes.set(`${value.kind}:${value.path}`, value)
      return () => { routes.delete(`${value.kind}:${value.path}`) }
    },
  }, {
    snapshot: () => ({ bots: [], ownedSessionIds: [], blockedSessionIds: [] }),
    run() { throw nextErr },
  })
  const route = routes.get('exact:/omnimux/bots')
  const send = async (err) => {
    nextErr = err
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ action: 'finishTask' }))]), {
      method: 'POST', url: '/omnimux/bots', headers: { host: HOST, origin: ORIGIN, 'content-type': 'application/json' }, socket: { encrypted: false },
    })
    const res = Object.assign(new EventEmitter(), {
      writeHead(status, fields) { this.status = status; this.headers = fields },
      end(body) { this.writableEnded = true; this.body = JSON.parse(body) },
    })
    await route.handler(req, res, OWNER)
    return res
  }

  const busyRes = await send(Object.assign(new Error('Task blocked'), {
    code: 'busy',
    details: { kind: 'close_guard', openCalls: [{ callId: 'c1' }] },
  }))
  assert.equal(busyRes.status, 409)
  assert.deepEqual(busyRes.body, {
    ok: false,
    code: 'busy',
    details: { kind: 'close_guard', openCalls: [{ callId: 'c1' }] },
  })

  const internalRes = await send(Object.assign(new Error('db exploded'), {
    details: { secretPath: '/internal/only' },
  }))
  assert.equal(internalRes.status, 500)
  assert.deepEqual(internalRes.body, { ok: false, code: 'internal' })

  dispose()
})
