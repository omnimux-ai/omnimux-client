import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createHubEventBus } from '../events/hub-event-bus.js'
import {
  APPROVAL_REQUESTED_EVENT,
  APPROVAL_RESOLVED_EVENT,
  createInteractiveConfirmCoordinator,
} from './interactive-confirm.js'
import { registerInteractiveConfirmRoutes } from './interactive-confirm-http.js'
import { createRuntimeSecurityGuard } from './runtime-guard.js'

function mockWebServer() {
  const routes = []
  return {
    routes,
    register(spec) {
      routes.push(spec)
      return () => {
        const idx = routes.indexOf(spec)
        if (idx >= 0) routes.splice(idx, 1)
      }
    },
    find(path) {
      return routes.find((r) => (r.kind === 'exact' ? r.path === path : path.startsWith(r.path)))
    },
  }
}

async function callRoute(route, { method = 'GET', url = '/omnimux/approvals/pending', body = null, peer = { principal: { kind: 'owner' } } } = {}) {
  let status = 200
  let raw = ''
  const headers = { 'content-type': 'application/json' }
  const req = Readable.from(body === null ? [] : [Buffer.from(JSON.stringify(body), 'utf8')])
  req.method = method
  req.url = url
  req.headers = headers
  req.socket = { remoteAddress: '127.0.0.1' }
  const res = {
    writableEnded: false,
    headersSent: false,
    statusCode: 200,
    setHeader() {},
    writeHead(code) { status = code; this.statusCode = code; this.headersSent = true },
    end(chunk) {
      if (chunk) raw += String(chunk)
      this.writableEnded = true
    },
  }
  await route.handler(req, res, peer)
  return { status, body: raw ? JSON.parse(raw) : null }
}

test('low-risk media cost confirmation supports session remember scoped by session and capability', async () => {
  const bus = createHubEventBus()
  const events = []
  const unsub = bus.subscribe((e) => events.push(e))
  const coordinator = createInteractiveConfirmCoordinator({ hubEvents: bus })
  const guard = createRuntimeSecurityGuard({
    homeDir: '/home/tester',
    dshHomeDir: '/home/tester/.dsh',
    costThresholdPoints: 50,
    batchThreshold: 3,
    interactiveConfirm: coordinator,
  })

  const execA = {
    name: 'omnimux_video_submit',
    callId: 'c1',
    agent: { session: { id: 'sess-a' } },
    arguments: { n: 4, dest: '/tmp/a.mp4' },
  }
  const p1 = guard.evaluatePreExecute(execA)
  await new Promise((r) => setTimeout(r, 0))
  const reqEvent = events.find((e) => e.type === APPROVAL_REQUESTED_EVENT)
  assert.ok(reqEvent)
  assert.equal(reqEvent.payload.allowRemember, true)

  const resolved = coordinator.resolve(reqEvent.payload.id, {
    decision: 'allow',
    rememberInSession: true,
  })
  assert.deepEqual(resolved, { ok: true, id: reqEvent.payload.id, decision: 'allow', remembered: true })
  assert.equal(await p1, null)
  assert.equal(events.some((e) => e.type === APPROVAL_RESOLVED_EVENT && e.payload.id === reqEvent.payload.id), true)

  // Same session + same capability passes automatically
  assert.equal(await guard.evaluatePreExecute(execA), null)

  // Duplicate resolve of consumed id fails with not-found
  assert.deepEqual(coordinator.resolve(reqEvent.payload.id, { decision: 'allow' }), { ok: false, code: 'not-found' })

  // Different session still prompts
  const execB = { ...execA, callId: 'c2', agent: { session: { id: 'sess-b' } } }
  const pB = guard.evaluatePreExecute(execB)
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(coordinator.listPending('sess-b').length, 1)
  coordinator.disposeSession('sess-b')
  assert.deepEqual(await pB, { kind: 'cancel' })

  // Session disposal clears grants too
  coordinator.disposeSession('sess-a')
  const pA2 = guard.evaluatePreExecute(execA)
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(coordinator.listPending('sess-a').length, 1)
  coordinator.disposeAll()
  assert.deepEqual(await pA2, { kind: 'cancel' })
  unsub()
})

test('live publish and unknown pricing strictly forbid session remember even when client requests it', async () => {
  const bus = createHubEventBus()
  const unsub = bus.subscribe(() => {})
  const coordinator = createInteractiveConfirmCoordinator({ hubEvents: bus })
  const guard = createRuntimeSecurityGuard({
    homeDir: '/home/tester',
    dshHomeDir: '/home/tester/.dsh',
    interactiveConfirm: coordinator,
    evaluateMediaCost: () => ({ priceStatus: 'unknown', pointsEstimate: null }),
  })

  // Live publish cannot be remembered
  const pubExec = {
    name: 'omnimux_publish_create',
    callId: 'pub-1',
    agent: { session: { id: 's-pub' } },
    arguments: { provider: 'tiktok_direct', account_ids: ['acc-1'] },
  }
  const pubPromise = guard.evaluatePreExecute(pubExec)
  await new Promise((r) => setTimeout(r, 0))
  const pubPending = coordinator.listPending('s-pub')
  assert.equal(pubPending.length, 1)
  assert.equal(pubPending[0].allowRemember, false)
  const pubRes = coordinator.resolve(pubPending[0].id, { decision: 'allow', rememberInSession: true })
  assert.equal(pubRes.remembered, false)
  assert.equal(await pubPromise, null)

  // Subsequent live publish must still prompt
  const pubPromise2 = guard.evaluatePreExecute(pubExec)
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(coordinator.listPending('s-pub').length, 1)
  const pub2 = coordinator.listPending('s-pub')[0]
  coordinator.resolve(pub2.id, { decision: 'deny', guidance: '先保存为草稿' })
  const denied = await pubPromise2
  assert.equal(denied.kind, 'deny')
  assert.equal(denied.reason, '用户拒绝本次执行并给出调整要求：先保存为草稿')

  // Unknown pricing cannot be remembered and never shows 0 points
  const unkExec = {
    name: 'omnimux_video_submit',
    callId: 'u-1',
    agent: { session: { id: 's-unk' } },
    arguments: { model: 'custom-relay', dest: '/tmp/u.mp4' },
  }
  const unkPromise = guard.evaluatePreExecute(unkExec)
  await new Promise((r) => setTimeout(r, 0))
  const unkPending = coordinator.listPending('s-unk')
  assert.equal(unkPending[0].allowRemember, false)
  assert.equal(unkPending[0].estimatedPoints, null)
  assert.ok(unkPending[0].specs.some((s) => s.value === '未获取实时报价'))
  const unkRes = coordinator.resolve(unkPending[0].id, { decision: 'allow', rememberInSession: true })
  assert.equal(unkRes.remembered, false)
  assert.equal(await unkPromise, null)

  coordinator.disposeAll()
  unsub()
})

test('falls back to standard ask when no UI client is connected and enforces HTTP route auth', async () => {
  const bus = createHubEventBus()
  const coordinator = createInteractiveConfirmCoordinator({ hubEvents: bus })
  const guard = createRuntimeSecurityGuard({
    homeDir: '/home/tester',
    dshHomeDir: '/home/tester/.dsh',
    interactiveConfirm: coordinator,
  })

  // subscriberCount === 0 => fallback ask
  const fallback = await guard.evaluatePreExecute({
    name: 'omnimux_publish_create',
    agent: { session: { id: 's-headless' } },
    arguments: { provider: 'tiktok_direct', account_ids: ['1'] },
  })
  assert.equal(fallback.kind, 'ask')

  // HTTP routes
  const server = mockWebServer()
  const disposeRoutes = registerInteractiveConfirmRoutes(server, {
    interactiveConfirm: coordinator,
    getConnection: () => ({ requestRejection: (req) => (req.headers['x-auth'] === 'ok' ? undefined : 401) }),
  })
  const pendingRoute = server.find('/omnimux/approvals/pending')
  assert.equal(pendingRoute.auth, 'required')
  const denied = await callRoute(pendingRoute, { peer: null })
  assert.equal(denied.status, 401)

  const unsub = bus.subscribe(() => {})
  const p = guard.evaluatePreExecute({
    name: 'omnimux_publish_create',
    agent: { session: { id: 's-http' } },
    arguments: { provider: 'tiktok_direct', account_ids: ['1'] },
  })
  await new Promise((r) => setTimeout(r, 0))
  const item = coordinator.listPending('s-http')[0]

  const resolveRoute = server.find(`/omnimux/approvals/${item.id}/resolve`)
  assert.equal(resolveRoute.auth, 'required')
  const bad = await callRoute(resolveRoute, {
    method: 'POST',
    url: `/omnimux/approvals/${item.id}/resolve`,
    body: { decision: 'invalid' },
    peer: null,
  })
  assert.equal(bad.status, 401)

  // Switch to peer-authorized connection
  disposeRoutes()
  registerInteractiveConfirmRoutes(server, {
    interactiveConfirm: coordinator,
    getConnection: () => ({ requestRejection: () => undefined }),
  })
  const resolveRoute2 = server.routes[server.routes.length - 1]
  const invalidDecision = await callRoute(resolveRoute2, {
    method: 'POST',
    url: `/omnimux/approvals/${item.id}/resolve`,
    body: { decision: 'bogus' },
  })
  assert.equal(invalidDecision.status, 400)

  const ok = await callRoute(resolveRoute2, {
    method: 'POST',
    url: `/omnimux/approvals/${item.id}/resolve`,
    body: { decision: 'deny', guidance: '改为 720p 单条' },
  })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.decision, 'deny')
  const out = await p
  assert.equal(out.kind, 'deny')
  assert.equal(out.reason, '用户拒绝本次执行并给出调整要求：改为 720p 单条')

  const dup = await callRoute(resolveRoute2, {
    method: 'POST',
    url: `/omnimux/approvals/${item.id}/resolve`,
    body: { decision: 'allow' },
  })
  assert.equal(dup.status, 404)

  unsub()
  coordinator.disposeAll()
})

test('registers approval prefix route without trailing slash matching DSH WebServer segment semantics', async () => {
  const routes = []
  const dshLikeWebServer = {
    routes,
    register(spec) {
      routes.push(spec)
      return () => {
        const idx = routes.indexOf(spec)
        if (idx >= 0) routes.splice(idx, 1)
      }
    },
    find(path) {
      const exact = routes.find((r) => r.kind === 'exact' && r.path === path)
      if (exact) return exact
      return routes.find((r) => (
        r.kind === 'prefix' && (path === r.path || path.startsWith(`${r.path}/`))
      )) || null
    },
  }
  const bus = createHubEventBus()
  const unsub = bus.subscribe(() => {})
  const coordinator = createInteractiveConfirmCoordinator({ hubEvents: bus })
  const guard = createRuntimeSecurityGuard({
    homeDir: '/home/tester',
    dshHomeDir: '/home/tester/.dsh',
    interactiveConfirm: coordinator,
  })
  const disposeRoutes = registerInteractiveConfirmRoutes(dshLikeWebServer, {
    interactiveConfirm: coordinator,
    getConnection: () => ({ requestRejection: () => undefined }),
  })

  try {
    for (const route of routes) {
      if (route.kind === 'prefix') {
        assert.equal(route.path.endsWith('/'), false, `prefix route must not end with '/': ${route.path}`)
      }
    }
    const p = guard.evaluatePreExecute({
      name: 'omnimux_publish_create',
      agent: { session: { id: 's-dsh-approval' } },
      arguments: { provider: 'tiktok_direct', account_ids: ['1'] },
    })
    await new Promise((r) => setTimeout(r, 0))
    const item = coordinator.listPending('s-dsh-approval')[0]
    assert.ok(item)

    const resolveRoute = dshLikeWebServer.find(`/omnimux/approvals/${item.id}/resolve`)
    assert.ok(resolveRoute, 'DSH WebServer prefix match must resolve /omnimux/approvals/:id/resolve')
    const res = await callRoute(resolveRoute, {
      method: 'POST',
      url: `/omnimux/approvals/${item.id}/resolve`,
      body: { decision: 'allow' },
    })
    assert.equal(res.status, 200)
    assert.equal(res.body.ok, true)
    assert.equal(res.body.decision, 'allow')
    assert.equal(await p, null)
  } finally {
    disposeRoutes()
    coordinator.disposeAll()
    unsub()
  }
})
