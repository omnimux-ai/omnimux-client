/**
 * End-to-end synergy regression test for four-way Canvas vs Clip routing:
 * exercises real hubEventBus, workbenchMailbox, mountWorkbenchContextInjector,
 * mountToolActivationCoordinator, mountSurfaceFollow, and createEventsClient
 * together without stubbing the routing pipeline.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createHubEventBus } from '../../../omnimux/src/events/hub-event-bus.js'
import { createWorkbenchMailbox } from '../../../omnimux/src/workbench/mailbox.js'
import { mountWorkbenchContextInjector } from '../../../omnimux/src/workbench/context-injector.js'
import { mountSurfaceFollow } from '../../../omnimux/src/workbench/surface-follow.js'
import { mountToolActivationCoordinator } from '../../../omnimux/src/tools/activation.js'
import { createEventsClient } from '../../../omnimux/src/client/events-client.js'

const here = dirname(fileURLToPath(import.meta.url))
const appTsx = readFileSync(join(here, '../../src/canvas/App.tsx'), 'utf8')
const bridgeJsx = readFileSync(join(here, '../../src/client/CanvasBridge.jsx'), 'utf8')
const tabJsx = readFileSync(join(here, '../../src/client/projects/CanvasTab.jsx'), 'utf8')

describe('Canvas vs Clip task routing E2E closed loop', () => {
  it('wires onGraphSummaryChange across App.tsx -> CanvasBridge.jsx -> CanvasTab.jsx', () => {
    assert.match(appTsx, /onGraphSummaryChange\?:\s*\(summary:\s*\{\s*workspaceId:\s*string;\s*nodeCount:\s*number;\s*ready:\s*boolean\s*\}\)\s*=>\s*void/)
    assert.match(appTsx, /const nodeCount = useCanvasStore\(\(state\) => state\.nodes\.length\)/)
    assert.match(bridgeJsx, /onGraphSummaryChange/)
    assert.match(tabJsx, /onGraphSummaryChange=\{handleGraphSummaryChange\}/)
    assert.match(tabJsx, /canvasNodeCount:\s*summary\.nodeCount/)
    assert.match(tabJsx, /canvasState:\s*'loading'/)
  })

  it('keeps empty default canvas neutral, auto-follows persisted standalone clip_edit safely, and honors collapse & canvas-portal guards', async () => {
    const bus = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents: bus })
    const registeredTools = new Map([
      ['omnimux_activate_tools', { name: 'omnimux_activate_tools' }],
      ['workbench_open_tab', { name: 'workbench_open_tab' }],
      ['workflow_create', { name: 'workflow_create' }],
      ['workflow_list', { name: 'workflow_list' }],
      ['clip_create', { name: 'clip_create' }],
      ['clip_edit', { name: 'clip_edit' }],
      ['clip_list', { name: 'clip_list' }],
      ['assets_list', { name: 'assets_list' }],
      ['products_list', { name: 'products_list' }],
      ['inspiration_search', { name: 'inspiration_search' }],
      ['omnimux_image_submit', { name: 'omnimux_image_submit' }],
    ])
    const listeners = new Map()
    const agents = new Map()
    const emit = (ev, ...args) => {
      for (const fn of [...(listeners.get(ev) ?? [])]) fn(...args)
    }
    const ctx = {
      logger: { warn: () => {} },
      tools: {
        register(tool) {
          registeredTools.set(tool.name, tool)
          return () => registeredTools.delete(tool.name)
        },
        definitions: () => [...registeredTools.values()],
      },
      systemPrompt: { section: () => () => {} },
      agents: { get: (id) => agents.get(id), list: () => [...agents.values()] },
      get: (name) => (name === 'agentPresets' ? { composedPreset: (ac) => ac.presetId } : undefined),
      on(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, new Set())
        listeners.get(ev).add(fn)
        return () => listeners.get(ev)?.delete(fn)
      },
      effect: (factory) => factory?.() ?? (() => {}),
    }

    const disposeActivation = mountToolActivationCoordinator(ctx, { mailbox })
    const disposeInjector = mountWorkbenchContextInjector(ctx, { mailbox })
    const disposeFollow = mountSurfaceFollow(ctx, { mailbox })

    const denied = new Set()
    const agent = {
      id: 'sess_routing',
      session: { id: 'sess_routing', header: { agentPreset: 'omni-agent' }, requestHeader: () => undefined },
      ctx: {
        presetId: 'omni-agent',
        tools: {
          restrict({ deny = [] }) {
            denied.clear()
            for (const name of deny) denied.add(name)
            return () => denied.clear()
          },
        },
        effect: (factory) => factory?.() ?? (() => {}),
      },
    }
    agents.set(agent.id, agent)

    let currentTab = 'omnimux-workflow:canvas'
    let panelOpen = true
    let canvasMeta = { canvasState: 'empty', canvasNodeCount: 0 }
    let activeClip = null
    const openCalls = []
    const acks = []

    const getUiContext = () => ({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now(),
      sessionId: 'sess_routing',
      surface: { tabId: currentTab, title: currentTab, panelOpen, focus: 'split' },
      view: {
        kind: currentTab === 'omnimux-workflow:canvas' ? 'canvas' : 'clip',
        extra: {
          ...(currentTab === 'omnimux-workflow:canvas' ? { workspaceId: 'ws_default', ...canvasMeta } : {}),
          ...(activeClip ? { clip: activeClip } : {}),
        },
      },
      selection: [],
    })

    const eventsClient = createEventsClient({
      getWorkbench: () => ({
        getCurrentSessionId: () => 'sess_routing',
        getUiContext,
        open: async (opts) => {
          openCalls.push(opts)
          currentTab = opts.tabId
          if (opts.view?.clip) activeClip = opts.view.clip
          return true
        },
      }),
      fetch: async (url, init) => {
        const body = JSON.parse(init.body)
        if (url.includes('/rpc/ack')) {
          acks.push(body)
          mailbox.handleRpcAck(body)
        }
        return { ok: true }
      },
    })
    const unsubBus = bus.subscribe((ev) => { void eventsClient.notifyMessageForTests(ev) })

    try {
      // 1. Seed empty default canvas shell before creating the agent -> workflow stays hidden
      mailbox.updateViewport(getUiContext())
      emit('agent/created', { agent })
      assert.equal(denied.has('workflow_create'), true)
      assert.equal(denied.has('clip_edit'), true)

      // 2. Step-1 injected context tags canvas: empty + neutral skip hint
      const preStep = [...(listeners.get('agent/pre-step') ?? [])][0]
      const decision = await preStep(
        { agent, turn: 1, step: 1, signal: new AbortController().signal },
        async () => ({ kind: 'enter', messages: [] }),
      )
      assert.match(decision.messages[0].content[0].text, /\| canvas: empty/)
      assert.match(decision.messages[0].content[0].text, /当前画布为空白默认页（0 个节点）/)

      // 3. Loading clip-recreate unlocks clip/media_gen/assets/products/inspiration, NOT workflow
      emit('tools/result', { agent, name: 'skill', arguments: { name: 'clip-recreate' } }, { isError: false, value: {} })
      assert.equal(denied.has('clip_edit'), false)
      assert.equal(denied.has('inspiration_search'), false)
      assert.equal(denied.has('products_list'), false)
      assert.equal(denied.has('workflow_create'), true)

      // 4. Persisted standalone headless clip_edit triggers controlled foreground switch with reveal=false
      const executeMiddleware = [...(listeners.get('tools/execute') ?? [])][0]
      await executeMiddleware(
        { name: 'clip_edit', turn: 1, agent },
        async () => ({
          isError: false,
          value: {
            mode: 'standalone',
            executionMode: 'headless',
            persisted: true,
            validateOnly: false,
            projectId: 'clip_e2e_1',
          },
        }),
      )
      assert.equal(openCalls.length, 1)
      assert.equal(openCalls[0].tabId, 'omnimux-clip:studio')
      assert.equal(openCalls[0].reveal, false)
      assert.equal(openCalls[0].preserveLayout, true)
      assert.equal(openCalls[0].view?.clip?.projectId, 'clip_e2e_1')
      assert.equal(currentTab, 'omnimux-clip:studio')
      assert.equal(acks.at(-1)?.code, 'opened')

      // 5. Canvas-bound clip_edit (mode='canvas') never steals focus to standalone Clip tab
      currentTab = 'omnimux-workflow:canvas'
      activeClip = null
      mailbox.updateViewport(getUiContext())
      await executeMiddleware(
        { name: 'clip_edit', turn: 2, agent },
        async () => ({
          isError: false,
          value: {
            mode: 'canvas',
            executionMode: 'headless',
            persisted: true,
            validateOnly: false,
            projectId: 'clip_node_e2e',
          },
        }),
      )
      assert.equal(openCalls.length, 1)

      // 6. Client collapses sidebar between heartbeats -> auto RPC is rejected with panel-collapsed
      panelOpen = false
      await eventsClient.notifyMessageForTests({
        type: 'omnimux:workbench:rpc',
        payload: {
          requestId: 'req_collapsed_e2e',
          auto: true,
          sessionId: 'sess_routing',
          tabId: 'omnimux-clip:studio',
        },
      })
      assert.equal(openCalls.length, 1)
      assert.equal(acks.at(-1)?.code, 'panel-collapsed')

      // 7. Canvas transition empty -> populated immediately unlocks workflow
      panelOpen = true
      canvasMeta = { canvasState: 'populated', canvasNodeCount: 1 }
      mailbox.updateViewport(getUiContext())
      assert.equal(denied.has('workflow_create'), false)
    } finally {
      unsubBus()
      eventsClient.disconnect()
      disposeFollow()
      disposeInjector()
      disposeActivation()
    }
  })
})
