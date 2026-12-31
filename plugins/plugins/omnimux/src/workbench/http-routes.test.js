import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Readable } from 'node:stream'
import { isLocalRequest, registerWorkbenchHttpRoutes } from './http-routes.js'
import { createHubEventBus } from '../events/hub-event-bus.js'
import { createWorkbenchMailbox } from './mailbox.js'

describe('Workbench HTTP Routes', () => {
  it('isLocalRequest validates origin / referer / sec-fetch-site', () => {
    assert.equal(isLocalRequest({ headers: {} }), true)
    assert.equal(isLocalRequest({ headers: { origin: 'http://127.0.0.1:45120' } }), true)
    assert.equal(isLocalRequest({ headers: { origin: 'http://localhost:45120' } }), true)
    assert.equal(isLocalRequest({ headers: { origin: 'https://evil.com' } }), false)
    assert.equal(isLocalRequest({ headers: { 'sec-fetch-site': 'cross-site' } }), false)
  })

  it('routes register on webServer.register', () => {
    const routes = []
    const fakeServer = {
      register: (route) => {
        routes.push(route)
        return () => {}
      },
    }

    const bus = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents: bus })

    const dispose = registerWorkbenchHttpRoutes(fakeServer, { hubEvents: bus, mailbox })

    assert.equal(routes.length, 2)
    const paths = routes.map((r) => r.path)
    assert.equal(paths.includes('/omnimux/events/stream'), false, 'event feed must not hold an HTTP request open')
    assert.ok(paths.includes('/omnimux/workbench/viewport'))
    assert.ok(paths.includes('/omnimux/workbench/rpc/ack'))
    dispose()
  })

  it('keeps authenticated routing details out of the shared model-facing mailbox', async t => {
    const hubEvents = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents })
    let viewportHandler
    t.after(registerWorkbenchHttpRoutes({
      register(route) {
        if (route.path === '/omnimux/workbench/viewport') viewportHandler = route.handler
        return () => {}
      },
    }, {
      hubEvents, mailbox, verifySession: sessionId => sessionId === 'chat-a',
      getConnection: () => ({ requestRejection: () => undefined }),
    }))
    const auth = hubEvents.attachWindow({ isAuthenticated: () => true, send: () => true })
    t.after(auth.dispose)
    const viewportDetails = { clip: { retainedCanvas: { workspaceId: 'ws_test', nodeId: 'clip', projectId: 'clip_a' } } }
    const envelope = { schemaVersion: 1, ok: true, capturedAt: Date.now(), sessionId: 'chat-a', viewportDetails }
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(envelope))]), {
      method: 'POST', headers: { 'x-omnimux-window-proof': auth.proof },
    })
    let status
    await viewportHandler(req, { writeHead(code) { status = code }, end() {} })
    assert.equal(status, 200)
    assert.deepEqual(hubEvents.getWindows('chat-a')[0].getViewport().viewportDetails, viewportDetails)
    assert.equal(mailbox.getActiveView('chat-a').uiContext.viewportDetails, undefined)
  })
})

it('only a live window queried for the review can confirm visibility via HTTP', async t => {
  const hubEvents = createHubEventBus()
  const mailbox = createWorkbenchMailbox({ hubEvents, rpcTimeoutMs: 150 })
  let acknowledge
  let canVerify = true
  t.after(registerWorkbenchHttpRoutes({
    register(route) {
      if (route.path === '/omnimux/workbench/rpc/ack') acknowledge = route.handler
      return () => {}
    },
  }, { hubEvents, mailbox, verifySession: async id => canVerify && id === 'current-review',
    getConnection: () => ({ requestRejection: () => undefined }) }))
  const sessionId = 'current-review'
  let requestId
  const attach = () => hubEvents.attachWindow({
    isAuthenticated: () => true,
    send(event) { requestId = event.payload.requestId; return true },
  })
  const register = async (sender, displayed = sessionId) => {
    const req = { headers: { 'x-omnimux-window-proof': sender.proof } }
    const snapshot = { schemaVersion: 1, ok: true, sessionId: displayed, capturedAt: Date.now(),
      surface: { tabId: 'omnimux-social:workbench', panelOpen: true }, view: { pageId: 'publish' } }
    assert.ok(await hubEvents.updateWindowViewport(req, snapshot, id => id === displayed))
  }
  const reply = async (sender, capturedAt = Date.now()) => {
    const body = { requestId, sessionId, capturedAt, ok: true, applied: true, code: 'already-active' }
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST', headers: sender ? { 'x-omnimux-window-proof': sender.proof } : {},
    })
    let status
    await acknowledge(req, { writeHead(code) { status = code }, end() {} })
    assert.equal(status, 200)
  }
  const closed = attach()
  await register(closed)
  const delayed = mailbox.isReviewVisible(sessionId)
  assert.ok(requestId)
  closed.dispose()
  await reply(closed)
  assert.equal(await delayed, false)
  const live = attach()
  t.after(live.dispose)
  await register(live)
  const pending = mailbox.isReviewVisible(sessionId)
  const newcomer = attach()
  t.after(newcomer.dispose)
  await register(newcomer)
  await reply(newcomer)
  await reply(live, Date.now() - 1000)
  await reply(null)
  assert.equal(await pending, false)
  const confirmed = mailbox.isReviewVisible(sessionId)
  await reply(live)
  assert.equal(await confirmed, true)
  await register(live, 'previous-session')
  const switched = mailbox.isReviewVisible(sessionId)
  await reply(live, Date.now() + 1)
  assert.equal(await switched, true, 'the previous heartbeat cannot veto a newer, verified session')
  canVerify = false
  const unavailable = mailbox.isReviewVisible(sessionId)
  await reply(live, Date.now() + 1)
  assert.equal(await unavailable, false, 'a session change still needs verification')
  canVerify = true
  const left = mailbox.isReviewVisible(sessionId)
  await reply(live, Date.now() - 1000)
  assert.equal(await left, false, 'a newer heartbeat in another session supersedes the receipt')
  mailbox.clearPending()
})
