import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { registerBotRoutes } from './bot-http.js'

const HOST = '127.0.0.1:23567'
const ORIGIN = `http://${HOST}`
const OWNER = { principal: { kind: 'owner' } }

function setup({ getSessionQuery, ownedSessionIds = [] } = {}) {
  let route
  let unavailable = false
  const requests = []
  const snapshot = { bots: [], ownedSessionIds, blockedSessionIds: [] }
  registerBotRoutes({ register(value) { route = value; return () => {} } }, {
    snapshot() {
      if (unavailable) throw Object.assign(new Error('Storage needs recovery'), { code: 'unavailable' })
      return snapshot
    },
    run(input) {
      requests.push(input)
      if (input.action === 'send') throw Object.assign(new Error('Old Session'), { code: 'stale' })
      return { sessionId: 'session-new' }
    },
  }, undefined, getSessionQuery)
  async function request({ method = 'GET', headers, chunks = [], peer = OWNER, missingPeer = false, onResponse } = {}) {
    const req = Object.assign(Readable.from(chunks.map(chunk => Buffer.from(chunk))), {
      method, headers: { host: HOST, ...headers }, socket: { encrypted: false },
    })
    const res = Object.assign(new EventEmitter(), {
      writeHead(status, fields) { this.status = status; this.headers = fields },
      end(body) { this.writableEnded = true; this.body = JSON.parse(body) },
    })
    onResponse?.(res)
    await route.handler(req, res, missingPeer ? undefined : peer)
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
  return { route, request, requests, snapshot, search, closeStorage: () => { unavailable = true } }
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
  return { header: { id: sessionId, cwd }, bestMatch: { sessionId, snippet, type, surface } }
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
    getSessionQuery: () => ({
      async listSessions() {
        return hits.filter(hit => hit.header.id !== 'unlisted').map(({ header }) => ({
          header: header.cwd === null ? { id: header.id } : header,
          live: true, persisted: true,
        }))
      },
      async searchSessions(input) {
        calls.push(input)
        const visible = hits.filter(hit => (!input.sessionFilters || input.sessionFilters[0].values.includes(hit.header.id))
          && input.eventFilters.every(filter => filter.values.includes(hit.bestMatch[filter.kind])))
        return { items: visible.slice(0, input.limit), ...(visible.length > input.limit ? { nextCursor: 'page2' } : {}) }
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
    sessionFilters: [{ kind: 'id', values: ['shadowed', 'tool', 'project-b', 'project-a'] }],
    eventFilters: [{ kind: 'type', values: ['user/message', 'assistant/message'] }, { kind: 'surface', values: ['current'] }],
  }])
  assert.deepEqual(qa.requests, [])
})

test('Project search requires a same-origin owner peer and validates the native query bound', async () => {
  let reads = 0
  const qa = setup({ getSessionQuery: () => { reads += 1 } })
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
    const qa = setup({ getSessionQuery: () => ({
      async listSessions() { return [hit] },
      searchSessions(_input, { signal }) {
        return new Promise(resolve => {
          signal.addEventListener('abort', () => { confirmedAbort = true; resolve({ items: [hit] }) }, { once: true })
          if (abortPeer) owner.abort()
          else disconnect()
        })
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
