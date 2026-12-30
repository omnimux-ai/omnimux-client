import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import { createWorkbenchContextMessage, mountWorkbenchContextInjector } from './context-injector.js'
import { createWindowRegistry } from '../events/windows.js'
import { createEventsClient } from '../client/events-client.js'
import { installWorkbenchGlobal, resetWorkbenchForTests } from '../client/workbench.js'
import { bindWorkbenchDeps } from '../client/workbench/host-adapter.js'
import { registerContextContributor, getUiContext } from '../client/workbench/context.js'
import { createClipComposer } from '../client/attachments/clipComposer.js'
import { createClipMentionSource } from '../client/attachments/clipMentionSource.ts'
import { clipContextFromEnvelope, formatCompactContextBlock, isEmptyOrLoadingCanvasShell } from './contract.js'

describe('Workbench Context Injector', () => {
  it('refreshes the authenticated Clip viewport before the first step, preserving canvas context on exit', async () => {
    const windows = createWindowRegistry()
    let now = 1000
    let active = true
    const byMode = mode => ({
      schemaVersion: 1, sessionId: 's1', ok: true, capturedAt: now,
      surface: { tabId: mode === 'standalone' ? 'omnimux-clip:studio' : 'omnimux-workflow:canvas', panelOpen: true },
      view: { extra: { workspaceId: 'ws_fixture', ...(active ? { clip: {
        mode, workspaceId: 'ws_fixture', nodeId: 'node_a', projectId: 'clip_a',
        title: 'Timeline', revision: 4, durationSec: 3, playheadSec: 1.25,
        selectedClips: [{ id: 'clip_1', trackId: 'video_1', name: 'Subtitle', startSec: 1, endSec: 2 }],
        unlisted: 'file:///private/never-in-context.mp4',
      } } : {}) } },
    })
    let mode = 'canvas'
    let snapshots = 0
    const credentials = windows.attachWindow({
      isAuthenticated: () => true,
      send(event) {
        assert.equal(event.type, 'omnimux:viewport:refresh')
        ++snapshots
        const update = { ...byMode(mode), refreshId: event.payload.requestId }
        void windows.updateWindowViewport(request, update)
        return true
      },
    })
    const request = { headers: { 'x-omnimux-window-proof': credentials.proof } }
    const stale = byMode(mode)
    assert.equal(await windows.updateWindowViewport(request, stale, id => id === 's1'), true)
    let handler
    mountWorkbenchContextInjector({ on(_event, callback) { handler = callback } }, {
      mailbox: { getActiveView: () => ({ uiContext: stale }) }, hubEvents: windows,
    })
    const start = async () => {
      ++now
      const { messages } = await handler({ agent: { session: { id: 's1' } }, step: 1 }, async () => ({ kind: 'enter', messages: [] }))
      return messages.map(message => message.content[0].text).join('\n')
    }
    const first = await start()
    assert.match(first, /mode: canvas.*projectId: clip_a.*revision: 4.*playheadSec: 1\.25.*workspaceId: ws_fixture.*nodeId: node_a/)
    assert.match(first, /selectedClips:.*Subtitle/)
    assert.doesNotMatch(first, /never-in-context/)
    mode = 'standalone'
    assert.match(await start(), /mode: standalone.*projectId: clip_a/)
    mode = 'canvas'
    active = false
    const afterExit = await start()
    assert.match(afterExit, /workspace: ws_fixture/)
    assert.doesNotMatch(afterExit, /clip_a|selectedClips/)
    assert.equal(snapshots, 3)
    credentials.dispose()
  })

  it('delivers first-step Clip context while an ordinary heartbeat is still in flight', async t => {
    const windows = createWindowRegistry()
    const registered = Promise.withResolvers()
    const heartbeatStarted = Promise.withResolvers()
    const releaseHeartbeat = Promise.withResolvers()
    let revision = 1
    let holdHeartbeat = false
    let client
    const credentials = windows.attachWindow({
      isAuthenticated: () => true,
      send(event) { void client.notifyMessageForTests(event); return true },
    })
    const envelope = () => ({
      schemaVersion: 1, ok: true, sessionId: 's1', capturedAt: 1000,
      surface: { tabId: 'omnimux-clip:studio', instanceId: 'tab:studio', panelOpen: true },
      view: { extra: { clip: { mode: 'standalone', projectId: 'clip_a', title: 'Timeline', revision, durationSec: 3, playheadSec: 1.25 } } },
    })
    const stale = envelope()
    const submissions = []
    client = createEventsClient({
      getWorkbench: () => ({ getUiContext: envelope }),
      async fetch(_url, options) {
        const body = JSON.parse(options.body)
        submissions.push(body)
        if (holdHeartbeat && !body.refreshId) {
          heartbeatStarted.resolve()
          await releaseHeartbeat.promise
        }
        const accepted = await windows.updateWindowViewport({ headers: options.headers }, body, id => id === 's1')
        if (accepted) registered.resolve()
        return { ok: accepted, status: accepted ? 200 : 403 }
      },
    })
    t.mock.method(console, 'warn', () => {})
    t.after(() => {
      client.disconnect()
      credentials.dispose()
      releaseHeartbeat.resolve()
    })
    void client.notifyMessageForTests({ type: 'omnimux:window-ready', payload: credentials })
    await registered.promise
    holdHeartbeat = true
    const heartbeat = client.pushViewport()
    await heartbeatStarted.promise
    revision = 2

    let handler
    mountWorkbenchContextInjector({ on(_event, callback) { handler = callback } }, {
      mailbox: { getActiveView: () => ({ uiContext: stale }) }, hubEvents: windows,
    })
    const { messages } = await handler({ agent: { session: { id: 's1' } }, step: 1 }, async () => ({ kind: 'enter', messages: [] }))
    assert.match(messages[0].content[0].text, /clip \| mode: standalone.*revision: 2/)
    assert.deepEqual(submissions.map(body => body.view.extra.clip.revision), [1, 1, 2])
    assert.match(submissions[2].refreshId, /^[0-9a-f-]{36}$/)

    releaseHeartbeat.resolve()
    await heartbeat
    assert.equal(windows.getWindows('s1')[0].getViewport().view.extra.clip.revision, 2)
  })

  it('creates native DSH context user message with correct snapshot structure', () => {
    const text = '<ui_context schema="1">\ntab: omnimux-assets:library\n</ui_context>'
    const msg = createWorkbenchContextMessage(text)

    assert.equal(msg.role, 'user')
    assert.equal(typeof msg.id, 'string')
    assert.deepEqual(msg.content, [{ type: 'text', text }])
    assert.equal(msg.source.kind, 'omnimux-workbench')
    assert.equal(msg.source.plugin, 'omnimux-workbench')
    assert.equal(msg.source.form, 'snapshot')
    assert.deepEqual(msg.source.sections, [{
      name: 'workbench-viewport',
      text,
    }])
  })

  it('skips injection on step > 1', async () => {
    const listeners = new Map()
    const ctx = {
      on: (ev, fn) => { listeners.set(ev, fn); return () => {} },
    }
    const mailbox = {
      getActiveView: () => ({
        ok: true,
        uiContext: {
          surface: { tabId: 'omnimux-assets:library', panelOpen: true },
        },
      }),
    }

    mountWorkbenchContextInjector(ctx, { mailbox })
    const handler = listeners.get('agent/pre-step')

    const decision = await handler(
      { agent: { session: { id: 's1' } }, turn: 1, step: 2, signal: {} },
      async () => ({ kind: 'enter', messages: [] }),
    )

    assert.equal(decision.messages.length, 0)
  })

  it('skips injection when panel is closed or tabId is missing', async () => {
    const listeners = new Map()
    const ctx = {
      on: (ev, fn) => { listeners.set(ev, fn); return () => {} },
    }
    let panelOpen = false
    let tabId = 'omnimux-assets:library'
    const mailbox = {
      getActiveView: () => ({
        ok: true,
        uiContext: {
          surface: { tabId, panelOpen },
        },
      }),
    }

    mountWorkbenchContextInjector(ctx, { mailbox })
    const handler = listeners.get('agent/pre-step')

    // 1. Panel closed
    const res1 = await handler(
      { agent: { session: { id: 's1' } }, turn: 1, step: 1, signal: {} },
      async () => ({ kind: 'enter', messages: [] }),
    )
    assert.equal(res1.messages.length, 0)

    // 2. TabId empty
    panelOpen = true
    tabId = null
    const res2 = await handler(
      { agent: { session: { id: 's1' } }, turn: 1, step: 1, signal: {} },
      async () => ({ kind: 'enter', messages: [] }),
    )
    assert.equal(res2.messages.length, 0)
  })

  it('injects context message when panel is open on step 1', async () => {
    const listeners = new Map()
    const ctx = {
      on: (ev, fn) => { listeners.set(ev, fn); return () => {} },
    }
    const mailbox = {
      getActiveView: (sessionId) => ({
        ok: true,
        sessionId,
        uiContext: {
          schemaVersion: 1,
          ok: true,
          capturedAt: Date.now(),
          surface: { tabId: 'omnimux-inspiration:library', title: '灵感社区', panelOpen: true, focus: 'split' },
          view: { kind: 'grid' },
        },
      }),
    }

    mountWorkbenchContextInjector(ctx, { mailbox })
    const handler = listeners.get('agent/pre-step')

    const userMsg = { role: 'user', content: [{ type: 'text', text: '分析视频 https://example.com' }] }
    const decision = await handler(
      { agent: { session: { id: 'session-xyz' } }, turn: 1, step: 1, signal: {} },
      async () => ({ kind: 'enter', messages: [userMsg] }),
    )

    assert.equal(decision.messages.length, 2)
    assert.equal(decision.messages[0], userMsg) // Original user message untouched!
    const contextMsg = decision.messages[1]
    assert.equal(contextMsg.source.kind, 'omnimux-workbench')
    assert.equal(contextMsg.source.plugin, 'omnimux-workbench')
    assert.equal(contextMsg.source.form, 'snapshot')
    assert.ok(contextMsg.content[0].text.includes('tab: omnimux-inspiration:library (灵感社区)'))
    assert.ok(contextMsg.content[0].text.includes('panel: open | focus: split'))
  })

  it('injects attached reference context natively while keeping user message pristine', async () => {
    const listeners = new Map()
    const ctx = {
      on: (ev, fn) => { listeners.set(ev, fn); return () => {} },
    }
    const mailbox = {
      getActiveView: (sessionId) => ({
        ok: true,
        sessionId,
        uiContext: {
          schemaVersion: 1,
          ok: true,
          capturedAt: Date.now(),
          surface: { panelOpen: false },
          attachedContextText: '### 会话关联上下文 (Attached Context):\n- [产品] 降噪耳机 (@.omnimux/products/prod_1.json)',
        },
      }),
    }

    mountWorkbenchContextInjector(ctx, { mailbox })
    const handler = listeners.get('agent/pre-step')

    const userMsg = { role: 'user', content: [{ type: 'text', text: '说说你分别收到的' }] }
    const decision = await handler(
      { agent: { session: { id: 'session-clean' } }, turn: 1, step: 1, signal: {} },
      async () => ({ kind: 'enter', messages: [userMsg] }),
    )

    // 验证：用户消息 100% 保持原始文本，且原生注入附件上下文消息
    assert.equal(decision.messages.length, 2)
    assert.equal(decision.messages[0].content[0].text, '说说你分别收到的')
    assert.match(decision.messages[1].content[0].text, /### 会话关联上下文/)
    assert.equal(decision.messages[1].source.kind, 'omnimux-workbench')
    assert.equal(decision.messages[1].source.form, 'snapshot')
  })

  it('carries the recommended action with the material when attached context has a unified reference', async () => {
    const listeners = new Map()
    const ctx = {
      on: (ev, fn) => { listeners.set(ev, fn); return () => {} },
    }
    const attachedContextText = [
      '### 会话关联上下文 (Attached Context):',
      '- [视频] She really woke up and chose GTA-style chaos. (`MP4`): @inspiration/insp_ad704927.mp4',
    ].join('\n')
    const mailbox = {
      getActiveView: (sessionId) => ({
        ok: true,
        sessionId,
        uiContext: {
          schemaVersion: 1,
          ok: true,
          capturedAt: Date.now(),
          surface: { panelOpen: false },
          attachedContextText,
        },
      }),
    }

    mountWorkbenchContextInjector(ctx, { mailbox })
    const handler = listeners.get('agent/pre-step')

    const userMsg = { role: 'user', content: [{ type: 'text', text: '/video-deconstruct 复刻这条爆款视频' }] }
    const decision = await handler(
      { agent: { session: { id: 'session-nav' } }, turn: 1, step: 1, signal: {} },
      async () => ({ kind: 'enter', messages: [userMsg] }),
    )

    // 消息条数与用户气泡保持原状，导航只落在同一条上下文消息内
    assert.equal(decision.messages.length, 2)
    assert.equal(decision.messages[0], userMsg)
    const injected = decision.messages[1].content[0].text
    assert.ok(injected.startsWith(attachedContextText))
    assert.match(injected, /<reference_navigation>/)
    assert.match(injected, /@inspiration\/insp_ad704927\.mp4/)
    assert.match(injected, /video_analyze/)
  })

  it('leaves attached context without a unified reference byte-identical', async () => {
    const listeners = new Map()
    const ctx = {
      on: (ev, fn) => { listeners.set(ev, fn); return () => {} },
    }
    const attachedContextText = '### 会话关联上下文 (Attached Context):\n- [产品] 降噪耳机 (@.omnimux/products/prod_1.json)'
    const mailbox = {
      getActiveView: (sessionId) => ({
        ok: true,
        sessionId,
        uiContext: { schemaVersion: 1, ok: true, capturedAt: Date.now(), surface: { panelOpen: false }, attachedContextText },
      }),
    }

    mountWorkbenchContextInjector(ctx, { mailbox })
    const handler = listeners.get('agent/pre-step')

    const decision = await handler(
      { agent: { session: { id: 'session-plain' } }, turn: 1, step: 1, signal: {} },
      async () => ({ kind: 'enter', messages: [] }),
    )

    assert.equal(decision.messages.length, 1)
    assert.equal(decision.messages[0].content[0].text, attachedContextText)
  })

  it('sanitizes P3-B inOut, frozen flags and mentionedClipEntities while omitting absent fields', () => {
    const cleanBase = clipContextFromEnvelope({
      surface: { tabId: 'omnimux-clip:studio', panelOpen: true },
      view: { extra: { clip: { mode: 'standalone', projectId: 'p1', title: 'Base', revision: 1, durationSec: 10, playheadSec: 2, selectedClips: [] } } },
    })
    assert.equal(Object.hasOwn(cleanBase, 'inOut'), false)
    assert.equal(Object.hasOwn(cleanBase, 'frozen'), false)
    assert.equal(Object.hasOwn(cleanBase, 'mentions'), false)

    const sanitized = clipContextFromEnvelope({
      surface: { tabId: 'omnimux-clip:studio', panelOpen: true },
      view: {
        extra: {
          clip: {
            mode: 'standalone',
            projectId: 'p1',
            title: 'Rich',
            revision: 3,
            durationSec: 20,
            playheadSec: 4.5,
            inOut: { inSec: 2, outSec: 8 },
            frozen: true,
            frozenAt: 1700000000,
            selectedClips: [],
            mentions: [
              { kind: 'clip', id: 'c1', trackId: 't1', label: 'Hero', startSec: 0, endSec: 5 },
              { kind: 'clip', id: 'c_bad_path', label: 'file:///var/tmp/secret.mp4', startSec: 0, endSec: 1 },
              { kind: 'bogus', id: 'c2', label: 'Nope' },
              { kind: 'range', label: '出入点', inSec: 2, outSec: 8 },
            ],
          },
        },
      },
    })
    assert.deepEqual(sanitized.inOut, { inSec: 2, outSec: 8 })
    assert.equal(sanitized.frozen, true)
    assert.equal(sanitized.mentions.length, 2)
    assert.deepEqual(sanitized.mentions[0], { kind: 'clip', id: 'c1', trackId: 't1', label: 'Hero', startSec: 0, endSec: 5 })
    assert.deepEqual(sanitized.mentions[1], { kind: 'range', label: '出入点', inSec: 2, outSec: 8 })

    const compact = formatCompactContextBlock({
      surface: { tabId: 'omnimux-clip:studio', title: '剪辑', panelOpen: true },
      view: { extra: { clip: sanitized } },
    })
    assert.match(compact, /inOut: 2-8 \| frozen: true/)
    assert.match(compact, /mentionedClipEntities:/)
    assert.doesNotMatch(compact, /secret\.mp4|bogus/)
  })

  it('freezes editor pointers & @ mentions on submit despite immediate post-submit scrub, then unfreezes next turn', async t => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
    const prevWin = globalThis.window
    const prevDoc = globalThis.document
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    resetWorkbenchForTests()
    const workbench = installWorkbenchGlobal(dom.window)

    let sessionId = 's-freeze'
    let playheadSec = 1.25
    let inOut = { inSec: 1.0, outSec: 4.5 }
    let selectedClips = [{ id: 'clip_intro', trackId: 'v1', name: 'Intro', startSec: 0, endSec: 3.5 }]

    bindWorkbenchDeps({
      sessions: { list: { getSnapshot: () => ({ current: sessionId }) } },
      sidebarRight: { active: () => ({ id: 'tab:clip', kind: 'omnimux-clip:studio', title: 'Clip' }), isExpanded: () => true },
    })
    const detachContrib = registerContextContributor('omnimux-clip:studio', () => ({
      kind: 'clip',
      view: {
        kind: 'clip',
        extra: {
          clip: {
            mode: 'standalone',
            projectId: 'proj_freeze',
            title: 'Freeze Test',
            revision: 4,
            revisionEpoch: 0,
            durationSec: 15,
            playheadSec,
            inOut,
            selectedClips,
            editorInstanceId: 'ed-1',
          },
        },
      },
    }), { merge: true })

    const detachCatalog = workbench.registerClipMentionCatalog(sessionId, () => ({
      projectId: 'proj_freeze',
      playheadSec,
      durationSec: 15,
      inOut,
      selectedClips,
      clips: [
        { id: 'clip_intro', name: 'Intro', trackId: 'v1', trackName: 'V1', startSec: 0, endSec: 3.5 },
        { id: 'clip_hero', name: 'Hero', trackId: 'v1', trackName: 'V1', startSec: 5, endSec: 9 },
      ],
      media: [],
      tracks: [{ id: 'v1', name: 'V1', type: 'video', index: 0, clipCount: 2 }],
      markers: [],
    }))

    const clipComposer = createClipComposer(dom.window, workbench)
    const uninstallComposer = clipComposer.install()
    const source = createClipMentionSource({ workbench, clipComposer })

    const windows = createWindowRegistry()
    let client
    const credentials = windows.attachWindow({
      isAuthenticated: () => true,
      send(event) { void client.notifyMessageForTests(event); return true },
    })
    const registered = Promise.withResolvers()
    client = createEventsClient({
      getWorkbench: () => ({ getUiContext, consumeClipTurnFreeze: workbench.consumeClipTurnFreeze }),
      async fetch(_url, options) {
        const body = JSON.parse(options.body)
        const accepted = await windows.updateWindowViewport({ headers: options.headers }, body, id => id === sessionId)
        if (accepted) registered.resolve()
        return { ok: accepted, status: accepted ? 200 : 403 }
      },
    })
    void client.notifyMessageForTests({ type: 'omnimux:window-ready', payload: credentials })
    await registered.promise

    t.after(() => {
      client.disconnect()
      credentials.dispose()
      uninstallComposer()
      detachCatalog()
      detachContrib()
      resetWorkbenchForTests()
      globalThis.window = prevWin
      globalThis.document = prevDoc
      dom.window.close()
    })

    // User submits with @Hero + @range while playhead=1.25s, inOut=1..4.5, selection=clip_intro
    clipComposer.freezeForSubmit(sessionId, {
      occurrences: [{ source: 'clip', ref: 'clip:clip:clip_hero' }],
    })
    // Simulate same-submit codec.serialize running right after capture freeze
    const serializedRange = await source.codec.serialize('clip:range', undefined, sessionId)
    assert.equal(serializedRange, '@出入点')

    // User IMMEDIATELY scrubs timeline after clicking Send!
    playheadSec = 9.0
    inOut = { inSec: 2.0, outSec: 8.0 }
    selectedClips = [{ id: 'clip_other', trackId: 'v1', name: 'Other', startSec: 10, endSec: 12 }]

    let handler
    mountWorkbenchContextInjector({ on(_ev, cb) { handler = cb } }, {
      mailbox: { getActiveView: () => ({ uiContext: null }) },
      hubEvents: windows,
    })

    // Turn 1 sees frozen pre-scrub snapshot + both mentioned entities
    const turn1 = await handler({ agent: { session: { id: sessionId } }, step: 1 }, async () => ({ kind: 'enter', messages: [] }))
    const turn1Text = turn1.messages.map((m) => m.content[0].text).join('\n')
    assert.match(turn1Text, /playheadSec: 1\.25.*inOut: 1-4\.5 \| frozen: true/)
    assert.match(turn1Text, /selectedClips:.*clip_intro/)
    assert.doesNotMatch(turn1Text, /clip_other/)
    assert.match(turn1Text, /mentionedClipEntities:.*"id":"clip_hero".*"kind":"range","label":"出入点","inSec":1,"outSec":4\.5/)

    // Turn 2 after single-turn freeze consumption (new submit with NO @ mentions) must NOT leak Turn 1 mentions
    clipComposer.freezeForSubmit(sessionId, { occurrences: [] })
    const turn2 = await handler({ agent: { session: { id: sessionId } }, step: 1 }, async () => ({ kind: 'enter', messages: [] }))
    const turn2Text = turn2.messages.map((m) => m.content[0].text).join('\n')
    assert.match(turn2Text, /playheadSec: 9.*inOut: 2-8 \| frozen: true/)
    assert.doesNotMatch(turn2Text, /mentionedClipEntities/)

    // Turn 3 without submit sees live unfrozen values
    const turn3 = await handler({ agent: { session: { id: sessionId } }, step: 1 }, async () => ({ kind: 'enter', messages: [] }))
    const turn3Text = turn3.messages.map((m) => m.content[0].text).join('\n')
    assert.match(turn3Text, /playheadSec: 9.*inOut: 2-8/)
    assert.doesNotMatch(turn3Text, /frozen: true/)
    assert.doesNotMatch(turn3Text, /mentionedClipEntities/)
  })

  it('skips injection when decision.__roomRelayed is true', async () => {
    let handler
    mountWorkbenchContextInjector(
      { on(_ev, cb) { handler = cb } },
      {
        mailbox: {
          getActiveView: () => ({
            uiContext: { ok: true, attachedContextText: 'SHOULD_NOT_REINJECT' },
          }),
        },
      },
    )
    const decision = await handler(
      { agent: { session: { id: 'bot-room-relay-1' } }, step: 1, signal: new AbortController().signal },
      async () => ({ kind: 'enter', __roomRelayed: true, messages: [] }),
    )
    assert.deepEqual(decision.messages, [])
  })

  it('classifies empty/loading canvas shells and emits compact neutral cue without middle dots', () => {
    const emptyEnv = {
      surface: { tabId: 'omnimux-workflow:canvas', title: '创作画布', panelOpen: true, focus: 'split' },
      view: { kind: 'canvas', extra: { workspaceId: 'ws_empty', canvasState: 'empty', canvasNodeCount: 0 } },
      selection: [],
    }
    const loadingEnv = {
      surface: { tabId: 'omnimux-workflow:canvas', title: '创作画布', panelOpen: true, focus: 'split' },
      view: { kind: 'canvas', extra: { workspaceId: 'ws_loading', canvasState: 'loading' } },
      selection: [],
    }
    const populatedEnv = {
      surface: { tabId: 'omnimux-workflow:canvas', title: '创作画布', panelOpen: true, focus: 'split' },
      view: { kind: 'canvas', extra: { workspaceId: 'ws_pop', canvasState: 'populated', canvasNodeCount: 3 } },
      selection: [],
    }
    const legacyEnv = {
      surface: { tabId: 'omnimux-workflow:canvas', title: '创作画布', panelOpen: true, focus: 'split' },
      view: { kind: 'canvas', extra: { workspaceId: 'ws_legacy' } },
      selection: [],
    }

    assert.equal(isEmptyOrLoadingCanvasShell(emptyEnv), true)
    assert.equal(isEmptyOrLoadingCanvasShell(loadingEnv), true)
    assert.equal(isEmptyOrLoadingCanvasShell(populatedEnv), false)
    assert.equal(isEmptyOrLoadingCanvasShell(legacyEnv), false)
    assert.equal(isEmptyOrLoadingCanvasShell({ ...emptyEnv, selection: [{ id: 'n1' }] }), false)

    const emptyBlock = formatCompactContextBlock(emptyEnv)
    assert.match(emptyBlock, /\| canvas: empty/)
    assert.match(emptyBlock, /当前画布为空白默认页（0 个节点）/)
    assert.equal(emptyBlock.includes('\u00b7'), false)

    const loadingBlock = formatCompactContextBlock(loadingEnv)
    assert.match(loadingBlock, /\| canvas: loading/)
    assert.doesNotMatch(loadingBlock, /当前画布为空白默认页/)

    const popBlock = formatCompactContextBlock(populatedEnv)
    assert.match(popBlock, /\| nodes: 3/)
    assert.doesNotMatch(popBlock, /当前画布为空白默认页/)
  })
})
