import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createWorkbenchMailbox } from './mailbox.js'
import { createEventsClient } from '../client/events-client.js'
import { createHubEventBus } from '../events/hub-event-bus.js'

describe('WorkbenchMailbox', () => {
  it('stores viewport and flags stale when capturedAt is old', () => {
    const mailbox = createWorkbenchMailbox()
    const now = Date.now()
    const freshRes = mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: now,
      surface: { tabId: 'omnimux-assets:library', panelOpen: true },
    })
    assert.equal(freshRes.ok, true)
    const view1 = mailbox.getActiveView()
    assert.equal(view1.ok, true)
    assert.equal(view1.stale, false)
    assert.equal(view1.uiContext.surface.tabId, 'omnimux-assets:library')

    // Stale check
    mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: now - 4000,
      surface: { tabId: 'omnimux-assets:library', panelOpen: true },
    })
    const view2 = mailbox.getActiveView()
    assert.equal(view2.stale, true)
  })

  it('handles RPC roundtrip with ack', async () => {
    const bus = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents: bus, rpcTimeoutMs: 1000 })

    let capturedEvent = null
    bus.subscribe((ev) => {
      if (ev.type === 'omnimux:workbench:rpc') {
        capturedEvent = ev
      }
    })

    const rpcPromise = mailbox.sendRpc({
      requestId: 'req_123',
      tabId: 'omnimux-assets:library',
      reason: '测试切页',
    })

    assert.ok(capturedEvent)
    assert.equal(capturedEvent.payload.requestId, 'req_123')

    // Simulate browser sending ack
    const ackRes = mailbox.handleRpcAck({
      requestId: 'req_123',
      ok: true,
      applied: true,
      code: 'opened',
      tabId: 'omnimux-assets:library',
    })
    assert.equal(ackRes.ok, true)

    const result = await rpcPromise
    assert.equal(result.ok, true)
    assert.equal(result.applied, true)
    assert.equal(result.code, 'opened')
  })

  it('timeouts RPC when ack does not arrive', async () => {
    const bus = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents: bus, rpcTimeoutMs: 50 })

    const result = await mailbox.sendRpc({
      requestId: 'req_timeout',
      tabId: 'omnimux-clip:studio',
      reason: '测试超时',
    })

    assert.equal(result.ok, true)
    assert.equal(result.applied, false)
    assert.equal(result.code, 'rpc-timeout')
  })

  it('isolates viewports by sessionId so concurrent tabs do not overwrite each other', () => {
    const mailbox = createWorkbenchMailbox()
    const now = Date.now()

    mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: now - 100,
      sessionId: 'ses_a',
      surface: { tabId: 'omnimux-assets:library', panelOpen: true, title: '资产库' },
    })
    mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: now,
      sessionId: 'ses_b',
      surface: {
        tabId: 'omnimux-workflow:canvas',
        panelOpen: true,
        title: '创作画布',
        openedTabs: [
          { id: 'tab:5', type: 'editor', title: 'Files', kind: 'files' },
          { id: 'omnimux-workflow:canvas', type: 'omnimux-workflow:canvas', title: '创作画布', kind: 'workbench' },
        ],
      },
    })

    const viewA = mailbox.getActiveView('ses_a')
    assert.equal(viewA.uiContext.surface.tabId, 'omnimux-assets:library')

    const viewB = mailbox.getActiveView('ses_b')
    assert.equal(viewB.uiContext.surface.tabId, 'omnimux-workflow:canvas')
    assert.equal(viewB.uiContext.surface.openedTabs[0].title, 'Files')

    // Without sessionId, return the freshest (ses_b)
    const freshest = mailbox.getActiveView()
    assert.equal(freshest.sessionId, 'ses_b')
    assert.equal(freshest.uiContext.surface.tabId, 'omnimux-workflow:canvas')
  })

  it('notifies onViewportUpdate listeners without emitting SSE and isolates listener errors', () => {
    const bus = createHubEventBus()
    const emitted = []
    bus.subscribe((ev) => emitted.push(ev))

    const mailbox = createWorkbenchMailbox({ hubEvents: bus })
    const seen = []
    const offGood = mailbox.onViewportUpdate((env) => {
      seen.push(env?.surface?.tabId ?? null)
    })
    mailbox.onViewportUpdate(() => {
      throw new Error('listener-boom')
    })

    const res1 = mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now(),
      sessionId: 'ses_v1',
      surface: { tabId: 'omnimux-clip:studio', panelOpen: true },
    })
    assert.equal(res1.ok, true)
    assert.deepEqual(seen, ['omnimux-clip:studio'])
    assert.deepEqual(emitted, [])

    offGood()
    mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now(),
      sessionId: 'ses_v1',
      surface: { tabId: 'omnimux-assets:library', panelOpen: true },
    })
    assert.deepEqual(seen, ['omnimux-clip:studio'])
  })
})

describe('growth review receipts across windows', () => {
  const tabId = 'omnimux-social:workbench'
  const request = { requestId: 'review', sessionId: 'foreground', tabId, view: { pageId: 'analytics' } }

  it('prefers the rendered review over an earlier queue receipt from another window', async (t) => {
    const bus = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents: bus })
    const deliveries = []
    const receipts = []
    let showReview
    let pageId = 'publish'
    for (const sessionId of ['other', 'foreground']) {
      const wb = {
        getCurrentSessionId: () => sessionId,
        open: () => sessionId === 'other' ? true : new Promise(resolve => {
          showReview = () => { pageId = 'analytics'; resolve(true) }
        }),
        getUiContext: () => ({ sessionId, surface: { tabId, panelOpen: true }, view: { pageId } }),
      }
      const client = createEventsClient({
        getWorkbench: () => wb,
        fetch: async (_url, { body }) => {
          const ack = JSON.parse(body)
          const result = mailbox.handleRpcAck(ack)
          receipts.push([ack.code, result.ok])
          return result
        },
      })
      const unsubscribe = bus.subscribe(event => deliveries.push(client.notifyMessageForTests(event)))
      t.after(() => { unsubscribe(); client.disconnect() })
    }
    const response = mailbox.sendRpc(request)
    await deliveries[0]
    assert.deepEqual(receipts, [['queued', true]])
    showReview()
    await deliveries[1]
    assert.equal((await response).code, 'opened')
    assert.deepEqual(receipts, [['queued', true], ['opened', true]])
  })

  it('keeps the queue receipt at the deadline only if no foreground response arrived', async () => {
    const mailbox = createWorkbenchMailbox({ hubEvents: createHubEventBus(), rpcTimeoutMs: 30 })
    const queued = { requestId: request.requestId, tabId, ok: true, applied: true, code: 'queued' }
    const fallback = mailbox.sendRpc(request)
    assert.ok(mailbox.handleRpcAck(queued).ok)
    assert.deepEqual(await fallback, queued)
    const foreground = mailbox.sendRpc(request)
    const opened = { ...queued, code: 'opened' }
    mailbox.handleRpcAck({ ...queued, background: true, applied: false, code: 'open-failed' })
    mailbox.handleRpcAck(opened)
    assert.deepEqual(await foreground, opened)
    const blocked = mailbox.sendRpc(request)
    mailbox.handleRpcAck(queued)
    const rejected = { ...queued, applied: false, code: 'view-not-confirmed' }
    mailbox.handleRpcAck(rejected)
    assert.deepEqual(await blocked, rejected)

    const concurrent = mailbox.sendRpc(request)
    mailbox.handleRpcAck(rejected)
    mailbox.handleRpcAck(opened)
    assert.deepEqual(await concurrent, opened)

    const cancelled = mailbox.sendRpc(request)
    mailbox.handleRpcAck(queued)
    mailbox.clearPending()
    assert.equal((await cancelled).code, 'rpc-cancelled')
  })

  it('prefers foreground open receipt over hidden sibling ack for non-review tabs', async () => {
    const bus = createHubEventBus()
    const w1 = bus.attachWindow({ send: () => true, isAuthenticated: () => true })
    const w2 = bus.attachWindow({ send: () => true, isAuthenticated: () => true })
    try {
      const mailbox = createWorkbenchMailbox({ hubEvents: bus, rpcTimeoutMs: 40 })
      const canvasRequest = { requestId: 'canvas-req', sessionId: 's1', tabId: 'omnimux-workflow:canvas' }
      const pending = mailbox.sendRpc(canvasRequest)
      mailbox.handleRpcAck({ requestId: 'canvas-req', tabId: canvasRequest.tabId, ok: true, applied: false, code: 'window-hidden', background: true })
      mailbox.handleRpcAck({ requestId: 'canvas-req', tabId: canvasRequest.tabId, ok: true, applied: true, code: 'opened' })
      const winner = await pending
      assert.equal(winner.applied, true)
      assert.equal(winner.code, 'opened')
      assert.equal('background' in winner, false)

      const fallbackPending = mailbox.sendRpc({ requestId: 'canvas-fb', sessionId: 's1', tabId: 'omnimux-workflow:canvas' })
      mailbox.handleRpcAck({ requestId: 'canvas-fb', tabId: canvasRequest.tabId, ok: true, applied: false, code: 'window-hidden', background: true })
      mailbox.handleRpcAck({ requestId: 'canvas-fb', tabId: canvasRequest.tabId, ok: true, applied: false, code: 'panel-collapsed', background: true })
      const fallback = await fallbackPending
      assert.equal(fallback.applied, false)
      assert.equal(fallback.code, 'panel-collapsed')
      assert.equal('background' in fallback, false)

      // Foreground failure must not be overwritten by a sibling background-session ack.
      const failurePending = mailbox.sendRpc({ requestId: 'canvas-fail', sessionId: 's1', tabId: 'omnimux-workflow:canvas' })
      mailbox.handleRpcAck({ requestId: 'canvas-fail', tabId: canvasRequest.tabId, ok: true, applied: false, code: 'open-failed' })
      mailbox.handleRpcAck({ requestId: 'canvas-fail', tabId: canvasRequest.tabId, ok: true, applied: false, code: 'background-session' })
      const failure = await failurePending
      assert.equal(failure.code, 'open-failed')

      // auto: true RPC must settle immediately without waiting for other windows.
      const autoPending = mailbox.sendRpc({ requestId: 'canvas-auto', sessionId: 's1', tabId: 'omnimux-workflow:canvas', auto: true })
      mailbox.handleRpcAck({ requestId: 'canvas-auto', tabId: canvasRequest.tabId, ok: true, applied: false, code: 'panel-collapsed' })
      assert.equal((await autoPending).code, 'panel-collapsed')
    } finally {
      w1.dispose()
      w2.dispose()
    }
  })
})
