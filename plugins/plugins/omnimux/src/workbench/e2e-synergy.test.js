import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createHubEventBus } from '../events/hub-event-bus.js'
import { createWorkbenchMailbox } from './mailbox.js'
import { mountWorkbenchTools } from './tools.js'
import { mountWorkbenchContextInjector } from './context-injector.js'
import { JSON_TOOL_OUTPUT } from '../tools/schema.js'
import { createEventsClient } from '../client/events-client.js'

describe('Agent-Workbench Synergy End-to-End Closed Loop', () => {
  it('verifies full cycle: context capture -> tool execution -> RPC bridge -> event invalidation', async () => {
    // 1. Setup Hub Host bus & mailbox & tools & context injector
    const bus = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents: bus })
    const tools = new Map()
    const listeners = new Map()
    const fakeCtx = {
      tools: { register: (t) => tools.set(t.name, t) },
      on: (event, handler) => {
        listeners.set(event, handler)
        return () => listeners.delete(event)
      },
    }
    mountWorkbenchTools(fakeCtx, { mailbox, jsonOut: JSON_TOOL_OUTPUT })
    mountWorkbenchContextInjector(fakeCtx, { mailbox })

    // 2. Client side setup
    let currentTab = 'omnimux-assets:library'
    const openWorkbenchMock = async ({ tabId }) => {
      currentTab = tabId
      return true
    }

    const fakeWorkbench = {
      open: openWorkbenchMock,
      getUiContext: () => ({
        schemaVersion: 1,
        ok: true,
        sessionId: 'test-session',
        capturedAt: Date.now(),
        surface: { tabId: currentTab, panelOpen: true, focus: 'gui' },
        view: { filterType: 'character' },
        selection: [{ id: 'ast_101', name: '测试角色' }],
      }),
    }

    const eventsClient = createEventsClient({
      getWorkbench: () => fakeWorkbench,
      fetch: async (url, opts) => {
        if (url.includes('/viewport')) {
          const body = JSON.parse(opts.body)
          mailbox.updateViewport(body)
          return { ok: true }
        }
        if (url.includes('/rpc/ack')) {
          const body = JSON.parse(opts.body)
          mailbox.handleRpcAck(body)
          return { ok: true }
        }
        return { ok: true }
      },
    })

    // Forward bus emits directly to eventsClient for in-memory E2E
    bus.subscribe((ev) => {
      eventsClient.notifyMessageForTests(ev)
    })

    mailbox.updateViewport(fakeWorkbench.getUiContext())
    const activeView = mailbox.getActiveView()
    assert.equal(activeView.ok, true)
    assert.equal(activeView.stale, false)
    assert.equal(activeView.uiContext.surface.tabId, 'omnimux-assets:library')

    const text = '请帮我生成一张正面照'
    const message = { role: 'user', content: [{ type: 'text', text }] }
    const preStepHandler = listeners.get('agent/pre-step')
    assert.ok(typeof preStepHandler === 'function')
    const agentDecision = await preStepHandler(
      { agent: { session: { id: 'test-session' } }, turn: 1, step: 1, signal: {} },
      async () => ({ kind: 'enter', messages: [message] }),
    )
    assert.equal(agentDecision.messages.length, 2)
    assert.deepEqual(agentDecision.messages[0], { role: 'user', content: [{ type: 'text', text }] })
    assert.equal(message.content[0].text, text)
    const injected = agentDecision.messages[1]
    assert.equal(injected.source.kind, 'omnimux-workbench')
    assert.equal(injected.source.plugin, 'omnimux-workbench')
    assert.ok(injected.content[0].text.includes('<ui_context schema="1">'))
    assert.ok(injected.content[0].text.includes('tab: omnimux-assets:library'))
    assert.ok(injected.content[0].text.includes('filter: character'))
    assert.ok(injected.content[0].text.includes('selected: 测试角色 (ast_101)'))

    // Step C: Agent calls workbench_open_tab to switch to workflow canvas
    const openTool = tools.get('workbench_open_tab')
    const rpcPromise = openTool.execute({
      tabId: 'omnimux-workflow:canvas',
      reason: '已生成角色，正在切换至创作画布完成编排',
    })

    const rpcRes = await rpcPromise
    assert.equal(rpcRes.ok, true)
    assert.equal(rpcRes.applied, true)
    assert.equal(rpcRes.code, 'opened')
    assert.equal(currentTab, 'omnimux-workflow:canvas')
    assert.ok(rpcRes.undoToken.startsWith('undo_'))

    // Step D: Backend emits assets:changed -> Client receives instant invalidation
    let refreshed = false
    eventsClient.subscribe('omnimux:assets:changed', (ev) => {
      if (ev.payload.op === 'create') {
        refreshed = true
      }
    })

    bus.emit({
      type: 'omnimux:assets:changed',
      payload: {
        lrev: 12,
        arev: 3,
        op: 'create',
        ids: ['ast_new_img'],
        assetType: 'character',
        at: Date.now(),
      },
    })

    assert.equal(refreshed, true, 'Front-end client instantly caught omnimux:assets:changed without 5s poll!')
  })
})
