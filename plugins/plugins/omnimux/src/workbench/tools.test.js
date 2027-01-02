import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mountWorkbenchTools, WORKBENCH_VIEWPORT_PROMPT_SECTION, MAX_TAB_SWITCHES_PER_SESSION } from './tools.js'
import { createHubEventBus } from '../events/hub-event-bus.js'
import { createEventsClient } from '../client/events-client.js'
import { createWorkbenchMailbox } from './mailbox.js'
import { JSON_TOOL_OUTPUT } from '../tools/schema.js'
import { createTestToolContext } from '../test-support/tool-context.js'

function captureTools() {
  return createTestToolContext()
}

describe('Workbench Tools', () => {
  it('registers tools with dsh-tools output contract and executes get_active_view', async () => {
    const { tools, ctx } = captureTools()
    const promptSections = []
    ctx.systemPrompt = {
      section(spec) {
        promptSections.push(spec)
        return () => {}
      },
    }

    const bus = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents: bus })
    mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now(),
      surface: { tabId: 'omnimux-assets:library', panelOpen: true },
      view: { kind: 'canvas', extra: { workspaceId: 'ws_abc' } },
    })

    mountWorkbenchTools(ctx, {
      mailbox,
      jsonOut: JSON_TOOL_OUTPUT,
    })

    assert.ok(tools.has('workbench_get_active_view'))
    assert.ok(tools.has('workbench_open_tab'))
    assert.equal(typeof tools.get('workbench_get_active_view').output.render, 'function')
    assert.equal(typeof tools.get('workbench_open_tab').output.render, 'function')

    const viewportSection = promptSections.find((s) => s.name === WORKBENCH_VIEWPORT_PROMPT_SECTION.name)
    assert.ok(viewportSection, 'workbench:viewport prompt registered')
    assert.equal(viewportSection.order, WORKBENCH_VIEWPORT_PROMPT_SECTION.order)
    assert.match(viewportSection.text, /ui_context/)
    assert.match(viewportSection.text, /workspace/)
    assert.match(viewportSection.text, /prompt-image/)
    assert.match(viewportSection.text, /prompt-video/)

    const getTool = tools.get('workbench_get_active_view')
    const viewRes = await getTool.execute({})
    assert.equal(viewRes.ok, true)
    assert.equal(viewRes.stale, false)
    assert.equal(viewRes.uiContext.surface.tabId, 'omnimux-assets:library')
    assert.equal(viewRes.uiContext.view.extra.workspaceId, 'ws_abc')
  })

  it('defaults to JSON_TOOL_OUTPUT when jsonOut is omitted', () => {
    const { tools, ctx } = captureTools()
    const bus = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents: bus })
    mountWorkbenchTools(ctx, { mailbox })
    assert.equal(tools.get('workbench_get_active_view').output, JSON_TOOL_OUTPUT)
  })

  it('workbench_open_tab respects panel-collapsed anti-annoyance guard', async () => {
    const { tools, ctx } = captureTools()
    const bus = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents: bus })

    mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now(),
      surface: { tabId: 'omnimux-assets:library', panelOpen: false },
    })

    mountWorkbenchTools(ctx, { mailbox, jsonOut: JSON_TOOL_OUTPUT })
    const openTool = tools.get('workbench_open_tab')

    const res = await openTool.execute({
      tabId: 'omnimux-workflow:canvas',
      reason: '需要切换至创作画布查看效果',
    })

    assert.equal(res.ok, true)
    assert.equal(res.applied, false)
    assert.equal(res.code, 'panel-collapsed')
  })

  it('workbench_open_tab returns already-active when opening same active tab', async () => {
    const { tools, ctx } = captureTools()
    const bus = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents: bus })

    mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now(),
      surface: { tabId: 'omnimux-assets:library', panelOpen: true },
    })

    mountWorkbenchTools(ctx, { mailbox, jsonOut: JSON_TOOL_OUTPUT })
    const openTool = tools.get('workbench_open_tab')

    const res = await openTool.execute({
      tabId: 'omnimux-assets:library',
      reason: '再次聚焦资产库',
    })

    assert.equal(res.ok, true)
    assert.equal(res.applied, true)
    assert.equal(res.code, 'already-active')
  })

  it('omits the retired standalone analytics tab and refuses requests for it', async () => {
    const { tools, ctx } = captureTools()
    const bus = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents: bus })
    const calls = []
    bus.subscribe(event => calls.push(event))
    mountWorkbenchTools(ctx, { mailbox })

    const tool = tools.get('workbench_open_tab')
    assert.equal(tool.parameters.properties.tabId.enum.includes('omnimux-analytics:library'), false)
    assert.equal(tool.parameters.properties.tabId.enum.includes('omnimux-social:workbench'), true)
    const result = await tool.execute({ tabId: 'omnimux-analytics:library', reason: '查看增长复盘' })
    assert.equal(result.applied, false)
    assert.equal(result.code, 'unknown-tab')
    assert.equal(calls.length, 0)
  })

  it('forwards the growth review view when Social Ops is already on another page', async () => {
    const { tools, ctx } = captureTools()
    const bus = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents: bus })
    const sessionId = 'social-session'
    const tabId = 'omnimux-social:workbench'
    const scope = { agent: { session: { id: sessionId } } }
    const open = { tabId, reason: '查看增长复盘', view: { pageId: 'analytics' } }
    mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now(),
      sessionId,
      surface: { tabId, panelOpen: true },
      view: { pageId: 'publish' },
    })
    const requests = []
    bus.subscribe(({ type, payload }) => {
      if (type !== 'omnimux:workbench:rpc') return
      requests.push(payload)
      mailbox.handleRpcAck({ requestId: payload.requestId, ok: true, applied: true, code: 'opened' })
    })
    mountWorkbenchTools(ctx, { mailbox })
    const tool = tools.get('workbench_open_tab')

    const result = await tool.execute(open, scope)
    assert.equal(result.code, 'opened')
    assert.equal(result.applied, true)
    assert.equal(requests.length, 1)
    assert.equal(requests[0].sessionId, sessionId)
    assert.deepEqual(requests[0].view, { pageId: 'analytics' })
  })

  it('leaves the social workbench unchanged for unknown views or disabled Agent switching', async () => {
    const { tools, ctx } = captureTools()
    const bus = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents: bus })
    const calls = []
    const settings = { allowAgentSwitchTab: true }
    bus.subscribe(event => calls.push(event))
    mountWorkbenchTools(ctx, { mailbox, getSettings: () => settings })
    const tool = tools.get('workbench_open_tab')
    const args = { tabId: 'omnimux-social:workbench', reason: '查看增长复盘' }
    const unknown = await tool.execute({ ...args, view: { pageId: 'unknown-page' } })
    assert.equal(unknown.applied, false)
    assert.equal(unknown.code, 'unknown-view')

    settings.allowAgentSwitchTab = false
    const denied = await tool.execute({ ...args, view: { pageId: 'analytics' } })
    assert.equal(denied.applied, false)
    assert.equal(denied.code, 'user-denied')
    assert.equal(calls.length, 0)
  })

  it('workbench_open_tab 在同为创作画布但切换不同 workspaceId 时正常下发 RPC 并不报 already-active', async () => {
    const { tools, ctx } = captureTools()
    const bus = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents: bus })

    mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now(),
      surface: { tabId: 'omnimux-workflow:canvas', panelOpen: true },
      view: {
        kind: 'canvas',
        extra: { workspaceId: 'ws_old_canvas' },
      },
    })

    let dispatchedPayload = null
    mailbox.sendRpc = async (payload) => {
      dispatchedPayload = payload
      return { ok: true, applied: true, code: 'opened', requestId: payload.requestId }
    }

    mountWorkbenchTools(ctx, { mailbox, jsonOut: JSON_TOOL_OUTPUT })
    const openTool = tools.get('workbench_open_tab')

    const res = await openTool.execute({
      tabId: 'omnimux-workflow:canvas',
      reason: '切换至新生成的画布',
      view: {
        extra: { workspaceId: 'ws_new_canvas' },
      },
    })

    assert.equal(res.ok, true)
    assert.equal(res.applied, true)
    assert.equal(res.code, 'opened')
    assert.ok(dispatchedPayload, '必须下发 RPC')
    assert.equal(dispatchedPayload.view?.extra?.workspaceId, 'ws_new_canvas')
  })

  it('用完本会话切换配额后返回可读中文说明，且不谎称可重试（#2104）', async () => {
    const { tools, ctx } = captureTools()
    const bus = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents: bus })

    mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now(),
      sessionId: 'session-quota',
      surface: { tabId: 'omnimux-assets:library', panelOpen: true },
    })
    let opened = 0
    mailbox.sendRpc = async (payload) => {
      opened += 1
      return { ok: true, applied: true, code: 'opened', requestId: payload.requestId }
    }

    mountWorkbenchTools(ctx, { mailbox, jsonOut: JSON_TOOL_OUTPUT })
    const openTool = tools.get('workbench_open_tab')

    for (let i = 0; i < MAX_TAB_SWITCHES_PER_SESSION; i += 1) {
      const allowed = await openTool.execute({ tabId: 'omnimux-workflow:canvas', reason: `第 ${i + 1} 次切换` })
      assert.equal(allowed.applied, true, '配额内应正常切换')
    }

    const blocked = await openTool.execute({ tabId: 'omnimux-workflow:canvas', reason: '再切一次' })
    assert.equal(blocked.ok, true)
    assert.equal(blocked.applied, false)
    assert.equal(blocked.code, 'quota-exceeded')
    assert.equal(blocked.retryable, false, '同会话内重试必然失败，不得暗示可重试')
    assert.match(blocked.message, /创作画布/, '面向用户说的是页签名，不是内部 tabId')
    assert.match(blocked.message, /手动打开/, '必须给出可执行动作')
    assert.equal(opened, MAX_TAB_SWITCHES_PER_SESSION, '超额后不得再发 RPC')
  })

  it('workbench_get_active_view and workbench_open_tab scope mailbox queries to exec sessionId', async () => {
    const { tools, ctx } = captureTools()
    const bus = createHubEventBus()
    const mailbox = createWorkbenchMailbox({ hubEvents: bus })
    mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now() - 10,
      sessionId: 'sess-a',
      surface: { tabId: 'omnimux-workflow:canvas', panelOpen: true },
      view: { kind: 'canvas', extra: { workspaceId: 'ws_a' } },
    })
    mailbox.updateViewport({
      schemaVersion: 1,
      ok: true,
      capturedAt: Date.now(),
      sessionId: 'sess-b',
      surface: { tabId: 'omnimux-assets:library', panelOpen: true },
      view: { kind: 'library' },
    })
    const sent = []
    mailbox.sendRpc = async (payload) => {
      sent.push(payload)
      return { ok: true, applied: true, code: 'queued', requestId: payload.requestId }
    }
    mountWorkbenchTools(ctx, { mailbox, jsonOut: JSON_TOOL_OUTPUT })

    const viewA = await tools.get('workbench_get_active_view').execute({}, { agent: { session: { id: 'sess-a' } } })
    assert.equal(viewA.sessionId, 'sess-a')
    assert.equal(viewA.uiContext.view.extra.workspaceId, 'ws_a')

    const openA = await tools.get('workbench_open_tab').execute(
      { tabId: 'omnimux-workflow:canvas', reason: '切换到会话 A 的第二页', view: { extra: { workspaceId: 'ws_a2' } } },
      { agent: { session: { id: 'sess-a' } } },
    )
    assert.equal(openA.applied, true)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].sessionId, 'sess-a')
    assert.equal(sent[0].view.extra.workspaceId, 'ws_a2')
  })
})

it('checks other live windows for the same review session before reporting a collapsed panel', async (t) => {
  const { tools, ctx } = captureTools()
  const bus = createHubEventBus()
  const mailbox = createWorkbenchMailbox({ hubEvents: bus })
  const sessionId = 'shared-social'
  const tabId = 'omnimux-social:workbench'
  const envelope = { schemaVersion: 1, ok: true, capturedAt: Date.now(), sessionId }
  const windows = []
  for (const panelOpen of [true, false]) {
    const handle = bus.attachWindow({ send: () => true, isAuthenticated: () => true })
    windows.push(handle)
    t.after(() => handle.dispose())
    const viewport = { ...envelope, surface: { tabId, panelOpen } }
    const req = { headers: { 'x-omnimux-window-proof': handle.proof } }
    assert.equal(await bus.updateWindowViewport(req, viewport, sid => sid === sessionId), true)
    assert.ok(mailbox.updateViewport(viewport).ok)
  }
  const requests = []
  bus.subscribe(({ payload }) => {
    requests.push(payload)
    mailbox.handleRpcAck({ requestId: payload.requestId, applied: true, ok: true, code: 'opened' })
  })
  mountWorkbenchTools(ctx, { mailbox })
  const open = () => tools.get('workbench_open_tab').execute({
    tabId, reason: '查看复盘', view: { pageId: 'analytics' },
  }, { agent: { session: { id: sessionId } } })
  assert.equal((await open()).code, 'opened')
  windows[0].dispose()
  assert.equal((await open()).code, 'panel-collapsed')
  assert.equal(requests.length, 1)
})

it('reconfirming a visible growth review leaves the full quota for actual switches', async (t) => {
  const { tools, ctx } = captureTools()
  const bus = createHubEventBus()
  const mailbox = createWorkbenchMailbox({ hubEvents: bus })
  const sessionId = 'review-quota'
  const tabId = 'omnimux-social:workbench'
  let pageId = 'analytics'
  let switches = 0
  const client = createEventsClient({
    getWorkbench: () => ({
      getCurrentSessionId: () => sessionId,
      getUiContext: () => ({ sessionId, surface: { tabId, panelOpen: true }, view: { pageId } }),
      open: async () => { switches++; pageId = 'analytics'; return true },
    }),
    fetch: async (_url, { body }) => mailbox.handleRpcAck(JSON.parse(body)),
  })
  const unsubscribe = bus.subscribe(event => client.notifyMessageForTests(event))
  t.after(() => { unsubscribe(); client.disconnect() })
  mountWorkbenchTools(ctx, { mailbox })
  const open = () => tools.get('workbench_open_tab').execute({
    tabId, reason: '查看复盘', view: { pageId: 'analytics' },
  }, { agent: { session: { id: sessionId } } })
  for (let i = 0; i < MAX_TAB_SWITCHES_PER_SESSION; i++) assert.equal((await open()).code, 'already-active')
  assert.equal(switches, 0)
  for (let i = 0; i < MAX_TAB_SWITCHES_PER_SESSION; i++) {
    pageId = 'publish'
    assert.equal((await open()).code, 'opened')
  }
  const cached = { schemaVersion: 1, ok: true, sessionId, capturedAt: Date.now(), surface: { tabId, panelOpen: true }, view: { pageId } }
  mailbox.updateViewport(cached)
  let extraOpens = 0
  const stop = bus.subscribe(event => { if (event.type === 'omnimux:workbench:rpc') extraOpens++ })
  t.after(stop)
  let frozen = true
  let turnRefreshes = 0
  async function connectWindow(readContext, consumeClipTurnFreeze) {
    const peer = createEventsClient({
      getWorkbench: () => ({ getUiContext: readContext, consumeClipTurnFreeze }),
      fetch: async (url, { body, headers }) => {
        const req = { headers }
        if (url.endsWith('/rpc/ack')) return mailbox.handleRpcAck(JSON.parse(body), bus.authorizeWindow(req))
        return { ok: await bus.updateWindowViewport(req, JSON.parse(body), () => true) }
      },
    })
    const handle = bus.attachWindow({
      isAuthenticated: () => true,
      send: event => {
        if (event.type === 'omnimux:viewport:refresh') turnRefreshes++
        void peer.notifyMessageForTests(event)
        return true
      },
    })
    t.after(() => { handle.dispose(); peer.disconnect() })
    await peer.notifyMessageForTests({ type: 'omnimux:window-ready', payload: handle })
    return handle
  }
  const handle = await connectWindow(() => ({ ...cached, view: { pageId } }))
  const clip = await connectWindow(() => ({
    ...cached, sessionId: 'other-clip', surface: { tabId: 'omnimux-clip:studio', panelOpen: true },
    view: { playhead: frozen ? 2 : 9 },
  }), () => { frozen = false })
  assert.equal((await open()).code, 'already-active')
  assert.equal(frozen, true, 'the review check cannot consume another session’s frozen Clip turn')
  assert.equal(turnRefreshes, 0)
  const clipViews = await bus.refreshViewports('other-clip')
  assert.equal(clipViews[0].view.playhead, 2)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(frozen, false, 'a normal turn still consumes the freeze')
  clip.dispose()
  assert.equal((await open()).code, 'already-active')
  const silent = bus.attachWindow({ isAuthenticated: () => true, send: () => true })
  t.after(() => silent.dispose())
  assert.deepEqual(await bus.refreshViewports(sessionId), [], 'a silent peer still blocks unique targeting')
  assert.equal((await open()).code, 'already-active', 'one verified foreground receipt confirms presence')
  pageId = 'publish'
  assert.equal((await open()).code, 'quota-exceeded', 'a silent peer cannot confirm a stale page')
  silent.dispose()
  assert.equal((await open()).code, 'quota-exceeded', 'a stale analytics heartbeat must not confirm the page')
  handle.dispose()
  assert.equal((await open()).code, 'quota-exceeded')
  const unrelated = await connectWindow(() => ({ ...cached, sessionId: 'different-review' }))
  assert.equal((await open()).code, 'quota-exceeded', 'a different visible review cannot stand in for the target')
  unrelated.dispose()
  assert.equal(extraOpens, 0)
  assert.equal(switches, MAX_TAB_SWITCHES_PER_SESSION)
})

it('checks other live windows, stale viewports, and expanded empty sidebars before rejecting non-review tabs as panel-collapsed', async (t) => {
  const { tools, ctx } = captureTools()
  const bus = createHubEventBus()
  const mailbox = createWorkbenchMailbox({ hubEvents: bus })
  const sessionId = 'multi-tab-session'
  const opened = []
  const hiddenWindow = bus.attachWindow({ send: () => true, isAuthenticated: () => true })
  const visibleWindow = bus.attachWindow({ send: () => true, isAuthenticated: () => true })
  t.after(() => {
    hiddenWindow.dispose()
    visibleWindow.dispose()
  })
  const now = Date.now()
  const openEnvelope = {
    schemaVersion: 1,
    ok: true,
    capturedAt: now,
    sessionId,
    surface: { tabId: 'omnimux-assets:library', panelOpen: true },
  }
  const hiddenEnvelope = {
    schemaVersion: 1,
    ok: true,
    capturedAt: now + 1,
    sessionId,
    surface: { tabId: 'omnimux-assets:library', panelOpen: false },
  }
  assert.equal(await bus.updateWindowViewport({ headers: { 'x-omnimux-window-proof': visibleWindow.proof } }, openEnvelope, sid => sid === sessionId), true)
  assert.equal(await bus.updateWindowViewport({ headers: { 'x-omnimux-window-proof': hiddenWindow.proof } }, hiddenEnvelope, sid => sid === sessionId), true)
  assert.ok(mailbox.updateViewport(openEnvelope).ok)
  assert.ok(mailbox.updateViewport(hiddenEnvelope).ok)

  const unsubscribe = bus.subscribe(({ type, payload }) => {
    if (type !== 'omnimux:workbench:rpc') return
    opened.push(payload)
    if (payload.sessionId === sessionId) {
      // Simulate a hidden sibling reporting window-hidden before the visible window finishes opening.
      mailbox.handleRpcAck({ requestId: payload.requestId, ok: true, applied: false, code: 'window-hidden', background: true })
    }
    mailbox.handleRpcAck({ requestId: payload.requestId, ok: true, applied: true, code: 'opened' })
  })
  t.after(unsubscribe)

  mountWorkbenchTools(ctx, { mailbox })
  const openTool = tools.get('workbench_open_tab')
  const scope = { agent: { session: { id: sessionId } } }

  const inspRes = await openTool.execute({
    tabId: 'omnimux-inspiration:library',
    reason: '展示监控名单，核对迁移目标',
    view: { tab: 'monitors' },
  }, scope)
  assert.equal(inspRes.applied, true)
  assert.equal(inspRes.code, 'opened')
  assert.equal('preferForeground' in opened[0], false)

  // Requesting the same tabId carried by a hidden/collapsed sibling must NOT short-circuit as already-active.
  const sameTabRes = await openTool.execute({
    tabId: 'omnimux-assets:library',
    reason: '在可见窗口中切换到素材库',
  }, scope)
  assert.equal(sameTabRes.applied, true)
  assert.equal(sameTabRes.code, 'opened')
  assert.equal(opened.length, 2)

  const canvasRes = await openTool.execute({
    tabId: 'omnimux-workflow:canvas',
    reason: '定位画布中的视频索引节点',
    view: { workspaceId: 'ws_sample' },
    highlightIds: ['node_sample_1'],
  }, scope)
  assert.equal(canvasRes.applied, true)
  assert.equal(canvasRes.code, 'opened')
  assert.equal(opened.length, 3)

  // Closing the only open window restores the collapsed-panel refusal with actionable message.
  visibleWindow.dispose()
  const collapsed = await openTool.execute({
    tabId: 'omnimux-workflow:canvas',
    reason: '再次打开画布查看原素材',
    view: { workspaceId: 'ws_sample' },
    highlightIds: ['node_sample_2'],
  }, scope)
  assert.equal(collapsed.ok, true)
  assert.equal(collapsed.applied, false)
  assert.equal(collapsed.code, 'panel-collapsed')
  assert.equal(collapsed.retryable, false)
  assert.match(collapsed.message, /创作画布/)
  assert.match(collapsed.message, /展开右侧栏|手动打开/)

  // Expanded empty rightbar (reason: no-workbench) registered on live window must not be blocked as collapsed.
  const emptyWin = bus.attachWindow({ send: () => true, isAuthenticated: () => true })
  const emptyEnvelope = {
    schemaVersion: 1,
    ok: true,
    capturedAt: Date.now(),
    reason: 'no-workbench',
    sessionId: 'empty-sidebar-session',
    surface: { tabId: null, panelOpen: false },
  }
  assert.equal(await bus.updateWindowViewport({ headers: { 'x-omnimux-window-proof': emptyWin.proof } }, emptyEnvelope, sid => sid === 'empty-sidebar-session'), true)
  mailbox.updateViewport(emptyEnvelope)
  assert.equal(mailbox.hasOpenPanel('empty-sidebar-session'), true)
  emptyWin.dispose()
  const emptyRes = await openTool.execute({
    tabId: 'omnimux-inspiration:library',
    reason: '在已展开但无标签的右栏打开灵感社区',
  }, { agent: { session: { id: 'empty-sidebar-session' } } })
  assert.equal(emptyRes.applied, true)
  assert.equal(emptyRes.code, 'opened')

  // Stale panelOpen=false viewport carrying the SAME tabId must not short-circuit as already-active or collapsed.
  mailbox.updateViewport({
    schemaVersion: 1,
    ok: true,
    capturedAt: Date.now() - 4000,
    sessionId: 'stale-session',
    surface: { tabId: 'omnimux-workflow:canvas', panelOpen: false },
  })
  const staleRes = await openTool.execute({
    tabId: 'omnimux-workflow:canvas',
    reason: '过期心跳后重试打开画布',
  }, { agent: { session: { id: 'stale-session' } } })
  assert.equal(staleRes.applied, true)
  assert.equal(staleRes.code, 'opened')
})

it('enriches client-reported panel-collapsed and window-hidden acks with retryable=false and message (including socialAnalytics)', async () => {
  const { tools, ctx } = captureTools()
  const bus = createHubEventBus()
  const mailbox = createWorkbenchMailbox({ hubEvents: bus })
  let replyCode = 'panel-collapsed'
  let replyMessage = undefined
  mailbox.sendRpc = async (payload) => ({
    ok: true,
    applied: false,
    code: replyCode,
    requestId: payload.requestId,
    ...(replyMessage ? { message: replyMessage } : {}),
  })
  mountWorkbenchTools(ctx, { mailbox })
  const openTool = tools.get('workbench_open_tab')

  const collapsed = await openTool.execute({
    tabId: 'omnimux-inspiration:library',
    reason: '展示现有监控名单入口',
  })
  assert.equal(collapsed.code, 'panel-collapsed')
  assert.equal(collapsed.retryable, false)
  assert.match(collapsed.message, /灵感社区/)

  replyCode = 'window-hidden'
  const hidden = await openTool.execute({
    tabId: 'omnimux-workflow:canvas',
    reason: '打开画布定位素材节点',
  })
  assert.equal(hidden.code, 'window-hidden')
  assert.equal(hidden.retryable, false)
  assert.match(hidden.message, /创作画布/)
  assert.match(hidden.message, /后台隐藏/)

  replyCode = 'panel-collapsed'
  replyMessage = '未能确认已打开增长复盘。请确认社媒运营已启用，并尝试从社媒运营手动打开。'
  const socialCollapsed = await openTool.execute({
    tabId: 'omnimux-social:workbench',
    view: { pageId: 'analytics' },
    reason: '打开增长复盘',
  })
  assert.equal(socialCollapsed.code, 'panel-collapsed')
  assert.equal(socialCollapsed.retryable, false)
  assert.match(socialCollapsed.message, /展开右侧栏|手动打开/)
})

it('expandIfCollapsed bypasses panel-collapsed on workbench_open_tab and expands a collapsed sidebar end-to-end', async (t) => {
  const { tools, ctx } = captureTools()
  const bus = createHubEventBus()
  const mailbox = createWorkbenchMailbox({ hubEvents: bus })
  const sessionId = 'expand-session'
  let expanded = false
  const openedTabs = []
  const sidebarRight = {
    isExpanded: () => expanded,
    toggleExpanded: () => { expanded = !expanded },
    active: () => openedTabs.at(-1) ?? null,
    open: (tabId) => { openedTabs.push({ id: `t_${openedTabs.length + 1}`, kind: tabId }) },
    focus: () => {},
  }
  const viewport = {
    schemaVersion: 1,
    ok: true,
    capturedAt: Date.now(),
    sessionId,
    surface: { tabId: 'omnimux-assets:library', panelOpen: false },
  }
  mailbox.updateViewport(viewport)

  const rpcPayloads = []
  const client = createEventsClient({
    fetch: async (_url, { body }) => mailbox.handleRpcAck(JSON.parse(body)),
    getWorkbench: () => ({
      getCurrentSessionId: () => sessionId,
      getUiContext: () => ({ ...viewport, surface: { ...viewport.surface, panelOpen: expanded } }),
      open: async (opts) => {
        rpcPayloads.push(opts)
        if (opts.reveal !== false && !sidebarRight.isExpanded()) {
          sidebarRight.toggleExpanded()
        }
        sidebarRight.open(opts.tabId)
        return true
      },
    }),
  })
  const unsubscribe = bus.subscribe((event) => {
    if (event.type === 'omnimux:workbench:rpc') rpcPayloads.push({ wire: event.payload })
    void client.notifyMessageForTests(event)
  })
  t.after(() => { unsubscribe(); client.disconnect() })

  mountWorkbenchTools(ctx, { mailbox })
  const openTool = tools.get('workbench_open_tab')
  assert.equal(openTool.parameters.properties.expandIfCollapsed?.type, 'boolean')

  // Default (omitted) still refuses when collapsed.
  const refused = await openTool.execute({
    tabId: 'omnimux-workflow:canvas',
    reason: '默认未传展开参数时保持收起',
  }, { agent: { session: { id: sessionId } } })
  assert.equal(refused.applied, false)
  assert.equal(refused.code, 'panel-collapsed')
  assert.equal(expanded, false)

  // Explicit expandIfCollapsed: true forwards flag, bypasses guard, and expands sidebar.
  const allowed = await openTool.execute({
    tabId: 'omnimux-workflow:canvas',
    reason: '用户明确要求打开创作画布查看',
    expandIfCollapsed: true,
  }, { agent: { session: { id: sessionId } } })
  assert.equal(allowed.applied, true)
  assert.equal(allowed.code, 'opened')
  assert.equal(rpcPayloads.find((p) => p.wire)?.wire?.expandIfCollapsed, true)
  assert.equal(expanded, true)
  assert.equal(openedTabs.at(-1)?.kind, 'omnimux-workflow:canvas')
})
