import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { collectStudioReturnOutputs, selectedStudioReturnRows } from '../../shared/clip/clipMediaOutputs.ts'
import { CANVAS_TAB_ID } from './projectCanvas.js'
import { createClipMediaReturn, readClipMediaReturn } from './clipMediaReturn.js'

const sessionId = 'studio-session'
const binding = { workspaceId: 'ws_open', nodeId: 'clip-node', projectId: 'clip_node_test' }
const openPage = { id: 'opened', canvasWorkspaceId: binding.workspaceId }
const recentPage = { id: 'recent', canvasWorkspaceId: 'ws_recent' }
const request = (options = {}) => ({
  id: 'test-request', sessionId, mode: 'standalone', projectId: 'clip_studio_test', title: 'Saved edit',
  isCurrent: () => true, returnToStudio: async () => true, ...options,
})

function setup({ opened = false, nativeTabs, workspaceExists, afterOpen } = {}) {
  const opens = []
  let inventory = Array.isArray(nativeTabs)
    ? [...nativeTabs]
    : (opened ? [{ sessionId, kind: CANVAS_TAB_ID, tabId: CANVAS_TAB_ID }] : [])
  let nextTab = 10
  const listeners = new Set()
  const subscribe = listener => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const notify = () => { for (const listener of listeners) listener() }
  const context = {
    status: 'ready', sessionId, workspaceId: 'current-workspace', workspacePath: '/test/workspace',
    project: { id: 'workflow-project', pages: [openPage, recentPage] }, activePage: recentPage,
  }
  const sidebarRight = {
    mounted: { getSnapshot: () => context.sessionId },
    openTabs: { getSnapshot: () => inventory, subscribe },
    isExpanded: () => true,
    async openTab(kind, opts) {
      const params = opts?.params || {}
      opens.push({ kind, tab: params, scope: params.scope })
      if (!inventory.some(row => row.sessionId === params.scope?.sessionId && row.kind === kind)) {
        inventory = [...inventory, { sessionId: params.scope?.sessionId, kind, tabId: `tab${nextTab}` }]
        nextTab += 1
      }
      notify()
      await afterOpen?.()
    },
  }
  const sidebarRightTabs = { get: id => id === CANVAS_TAB_ID ? { id: `omnimux-tab:${id}`, kind: id } : undefined }
  const manager = createClipMediaReturn({
    workspaceContext: { getSnapshot: () => context },
    getSidebarRight: () => sidebarRight,
    getSidebarRightTabs: () => sidebarRightTabs,
    t: () => 'Canvas',
    workspaceExists: workspaceExists ?? (async () => true),
  })
  const closeTab = (tabId, owner = sessionId) => {
    inventory = inventory.filter(row => row.tabId !== tabId || row.sessionId !== owner)
    notify()
  }
  const openCanvasId = () => inventory.find(row => row.sessionId === sessionId && row.kind === CANVAS_TAB_ID)?.tabId
  return { manager, opens, context, closeTab, openCanvasId, listeners, sidebarRight }
}

async function assertStudioTarget(t, opened, page) {
  const checked = []
  const { manager, opens } = setup({ opened, workspaceExists: async id => { checked.push(id); return true } })
  t.after(() => manager.dispose())
  if (opened) {
    manager.registerSeat(sessionId, CANVAS_TAB_ID, {
      read: () => ({ tab: { id: CANVAS_TAB_ID, meta: { pageId: openPage.id, canvasSessionId: sessionId } }, workspaceId: openPage.canvasWorkspaceId }),
    })
  }
  const received = []
  const transfer = await manager.prepare(request({ returnToStudio: async rows => { received.push(rows); return true } }))
  assert.deepEqual(checked, [page.canvasWorkspaceId])
  assert.deepEqual(opens, [])
  assert.equal(await transfer.activate(), true)
  assert.equal(await transfer.activate(), false)
  assert.equal(opens.length, 1)
  assert.equal(opens[0].tab.meta.pageId, page.id)
  assert.equal(opens[0].scope.canvasWorkspaceId, page.canvasWorkspaceId)
  assert.equal(opens[0].scope.sessionId, sessionId)
  const pending = readClipMediaReturn(manager.getSnapshot(), sessionId, page.canvasWorkspaceId)
  assert.equal(pending.transfer.projectId, 'clip_studio_test')
  assert.equal(readClipMediaReturn(manager.getSnapshot(), 'other-session', page.canvasWorkspaceId), undefined)
  await manager.run(pending.transfer, () => pending.transfer.returnToStudio([]))
  assert.deepEqual(received, [[]])
  assert.equal(readClipMediaReturn(manager.getSnapshot(), sessionId, page.canvasWorkspaceId), undefined)
}

test('Studio reuses its session’s open Canvas and cancellation consumes the original handoff', t => assertStudioTarget(t, true, openPage))
test('Studio opens an existing recent Canvas when its session has no Canvas tab', t => assertStudioTarget(t, false, recentPage))

test('Closing the native Canvas releases the handoff and reopens the same recent Canvas for the current Studio project', async t => {
  const checked = []
  const { manager, opens, closeTab, openCanvasId, listeners } = setup({
    nativeTabs: [], workspaceExists: async id => { checked.push(id); return true },
  })
  t.after(() => manager.dispose())
  const oldReturns = []
  const first = await manager.prepare(request({ returnToStudio: async rows => { oldReturns.push(rows); return true } }))
  assert.equal(await first.activate(), true)
  const firstTab = openCanvasId()
  const old = readClipMediaReturn(manager.getSnapshot(), sessionId, recentPage.canvasWorkspaceId).transfer
  const unmount = manager.registerSeat(sessionId, firstTab, { read: () => ({ workspaceId: recentPage.canvasWorkspaceId }) })
  closeTab(firstTab)
  assert.equal(manager.getSnapshot().size, 0, 'The host removed the tab before its component unmounted')
  assert.equal(manager.isBound(old), false)
  assert.equal(listeners.size, 0)
  unmount()

  const returned = []
  const second = await manager.prepare(request({
    id: 'second-request', projectId: 'clip_studio_second', title: 'Second draft',
    returnToStudio: async rows => { returned.push(rows); return true },
  }))
  assert.equal(await second.activate(), true)
  first.dispose()
  assert.notEqual(openCanvasId(), firstTab)
  assert.deepEqual(checked, [recentPage.canvasWorkspaceId, recentPage.canvasWorkspaceId])
  assert.equal(opens.length, 2)
  assert.deepEqual(opens[1].scope, opens[0].scope)
  const current = readClipMediaReturn(manager.getSnapshot(), sessionId, recentPage.canvasWorkspaceId).transfer
  assert.equal(current.projectId, 'clip_studio_second')
  assert.equal(current.title, 'Second draft')
  await manager.run(current, () => current.returnToStudio([]))
  assert.deepEqual(oldReturns, [])
  assert.deepEqual(returned, [[]])
  assert.equal(manager.getSnapshot().size, 0)
  assert.equal(listeners.size, 0)
})

test('An unmounted Canvas body retains its handoff while the native tab remains open', async t => {
  const nativeTabs = [
    { sessionId, tabId: 'tab2', kind: CANVAS_TAB_ID },
    { sessionId: 'other-session', tabId: 'tab2', kind: CANVAS_TAB_ID },
  ]
  const { manager, context, closeTab, listeners } = setup({ nativeTabs })
  t.after(() => manager.dispose())
  const mount = () => manager.registerSeat(sessionId, 'tab2', {
    read: () => ({ tab: { id: 'tab2' }, workspaceId: openPage.canvasWorkspaceId }),
  })
  const unmount = mount()
  const handle = await manager.prepare(request())
  assert.equal(await handle.activate(), true)
  const pending = readClipMediaReturn(manager.getSnapshot(), sessionId, openPage.canvasWorkspaceId)
  unmount()
  context.sessionId = 'other-session'
  closeTab('tab2', 'other-session')
  assert.equal(readClipMediaReturn(manager.getSnapshot(), sessionId, openPage.canvasWorkspaceId), pending)
  context.sessionId = sessionId
  const unmountAgain = mount()
  assert.equal(manager.isBound(pending.transfer), true)
  assert.equal(await manager.prepare(request({ id: 'another-request' })), undefined)
  unmountAgain()
  manager.dispose()
  assert.equal(listeners.size, 0)
})

test('Closing the Canvas while returning keeps the busy lock until the submit settles', async t => {
  const { manager, closeTab, openCanvasId, listeners } = setup({ nativeTabs: [] })
  t.after(() => manager.dispose())
  const handle = await manager.prepare(request())
  assert.equal(await handle.activate(), true)
  const { transfer } = readClipMediaReturn(manager.getSnapshot(), sessionId, recentPage.canvasWorkspaceId)
  const finish = Promise.withResolvers()
  const submitting = manager.run(transfer, () => finish.promise)
  closeTab(openCanvasId())
  assert.equal(readClipMediaReturn(manager.getSnapshot(), sessionId, recentPage.canvasWorkspaceId).busy, true)
  assert.equal(manager.isBound(transfer), false)
  assert.equal(await manager.prepare(request({ id: 'while-submitting' })), undefined)
  let submittedAgain = false
  await manager.run(transfer, () => { submittedAgain = true; return true })
  assert.equal(submittedAgain, false)
  finish.resolve('retry')
  await submitting
  assert.equal(manager.getSnapshot().size, 0, 'A failed submit cannot restore the closed tab’s handoff')
  assert.equal(listeners.size, 0)
  const next = await manager.prepare(request({ id: 'after-submit' }))
  assert.equal(await next.activate(), true)
})

test('A Canvas closed before its open acknowledges cannot claim a replacement handoff', async t => {
  const finish = Promise.withResolvers()
  const { manager, closeTab, openCanvasId } = setup({ nativeTabs: [], afterOpen: () => finish.promise })
  t.after(() => manager.dispose())
  const first = await manager.prepare(request())
  const opening = first.activate()
  const tabId = openCanvasId()
  assert.ok(tabId)
  closeTab(tabId)
  const next = await manager.prepare(request({ id: 'next-request' }))
  assert.ok(next)
  const reopening = next.activate()
  finish.resolve()
  assert.equal(await opening, false)
  assert.equal(await reopening, true)
  assert.notEqual(openCanvasId(), tabId)
  assert.equal(readClipMediaReturn(manager.getSnapshot(), sessionId, recentPage.canvasWorkspaceId).transfer.requestId, 'next-request')
})

test('Studio can start another handoff after closing a legacy Canvas tab', async t => {
  const { manager, closeTab, openCanvasId, context } = setup()
  t.after(() => manager.dispose())
  const handle = await manager.prepare(request())
  assert.equal(await handle.activate(), true)
  context.sessionId = 'other-session'
  closeTab('not-our-tab', 'other-session')
  assert.equal(manager.getSnapshot().size, 1)
  context.sessionId = sessionId
  closeTab(openCanvasId())
  assert.equal(manager.getSnapshot().size, 0)
  const next = await manager.prepare(request({ id: 'after-legacy-close' }))
  assert.equal(await next.activate(), true)
})

test('Studio refuses missing Canvas workspaces and delayed navigation from a switched session', async t => {
  const missing = setup({ workspaceExists: async () => false })
  t.after(() => missing.manager.dispose())
  assert.equal(await missing.manager.prepare(request()), undefined)
  assert.deepEqual(missing.opens, [])

  const check = Promise.withResolvers()
  const later = setup({ workspaceExists: () => check.promise })
  t.after(() => later.manager.dispose())
  const pending = later.manager.prepare(request())
  later.context.sessionId = 'another-session'
  check.resolve(true)
  assert.equal(await pending, undefined)
  assert.deepEqual(later.opens, [])
  assert.equal(later.manager.getSnapshot().size, 0)
})

test('Canvas captures the existing upstream set only for the visible bound Portal', async t => {
  const { manager, opens, context } = setup({ opened: true })
  t.after(() => manager.dispose())
  const captured = []
  const baseline = new Map()
  let portal = binding
  const adapter = { captureBaseline: target => { captured.push(target); return baseline } }
  manager.registerSeat(sessionId, CANVAS_TAB_ID, { read: () => ({ workspaceId: binding.workspaceId, adapter, visible: true, portal }) })
  const fromCanvas = request({ mode: 'canvas', ...binding })
  const stale = manager.prepare(fromCanvas)
  portal = { ...binding, projectId: 'clip_node_other' }
  assert.equal(stale.activate(), false)
  assert.equal(manager.prepare(fromCanvas), undefined)
  portal = binding
  const handle = manager.prepare(fromCanvas)
  assert.equal(handle.activate(), true)
  assert.equal(captured.length, 1)
  assert.deepEqual(opens, [])
  const pending = readClipMediaReturn(manager.getSnapshot(), sessionId, binding.workspaceId)
  assert.equal(pending.transfer.baseline, baseline)
  context.sessionId = 'another-session'
  await manager.run(pending.transfer, () => assert.fail('The original Canvas is no longer active'))
  handle.dispose()
  assert.equal(manager.getSnapshot().size, 0)
})

test('Native Canvas tabs are resolved by session and instance even when the legacy split tree is empty', async t => {
  const nativeTabs = [
    { sessionId: 'other-session', tabId: 'tab4', kind: CANVAS_TAB_ID },
    { sessionId, tabId: 'tab2', kind: CANVAS_TAB_ID },
  ]
  const checked = []
  const { manager, opens } = setup({ nativeTabs, workspaceExists: async id => { checked.push(id); return true } })
  t.after(() => manager.dispose())
  const baseline = new Map()
  const adapter = { captureBaseline: () => baseline }
  const tab = { id: 'tab2', title: 'Open canvas', meta: { pageId: openPage.id, canvasSessionId: sessionId } }
  manager.registerSeat('other-session', 'tab4', { read: () => assert.fail('Do not read a Canvas in another session') })
  const unregister = manager.registerSeat(sessionId, tab.id, {
    read: () => ({ tab, workspaceId: openPage.canvasWorkspaceId, adapter, visible: true, portal: binding }),
  })

  const portal = manager.prepare(request({ mode: 'canvas', ...binding }))
  assert.ok(portal, 'Read the mounted native Canvas by its real tab id')
  assert.equal(portal.activate(), true)
  assert.equal(readClipMediaReturn(manager.getSnapshot(), sessionId, binding.workspaceId).transfer.baseline, baseline)
  assert.deepEqual(opens, [])
  portal.dispose()

  const studio = await manager.prepare(request())
  assert.deepEqual(checked, [openPage.canvasWorkspaceId])
  assert.equal(await studio.activate(), true)
  assert.equal(opens[0].tab.title, tab.title)
  assert.equal(opens[0].tab.meta.pageId, openPage.id)
  studio.dispose()
  unregister()
  assert.equal(manager.prepare(request({ mode: 'canvas', ...binding })), undefined)
})

function generation(nodeId, overrides = {}) {
  return { id: nodeId, type: 'material', data: { nodeKind: 'generate', status: 'completed',
    materialType: 'audio', label: 'Generated audio', ...overrides } }
}

const digestA = `sha256:${'a'.repeat(64)}`
const digestB = `sha256:${'b'.repeat(64)}`
const pinned = (workspaceId, version) => `/omnimux-workflow/api/workspaces/${workspaceId}/file?${new URLSearchParams({ rel: 'artifacts/voice.wav', rev: version })}`

test('Studio offers only completed same-workspace media and refuses a changed selection', () => {
  const url = pinned(binding.workspaceId, digestA)
  const rows = collectStudioReturnOutputs([
    generation('selected', { mediaUrl: url }),
    generation('pending', { status: 'running', mediaUrl: url }),
    generation('simulated', { simulated: true, mediaUrl: url }),
    generation('imported', { nodeKind: 'import', mediaUrl: url }),
    generation('another-workspace', { mediaUrl: pinned('ws_other', digestA) }),
    generation('external', { mediaUrl: `https://example.invalid${url}` }),
    generation('mutable', { mediaUrl: url.split('&')[0] }),
  ], binding.workspaceId)
  assert.equal(rows.length, 1)
  const selected = selectedStudioReturnRows(rows, rows)
  assert.deepEqual(selected, [{ id: `${binding.workspaceId}:selected:0`, type: 'audio', name: 'Generated audio', url, version: digestA }])
  const next = collectStudioReturnOutputs([generation('selected', { mediaUrl: pinned(binding.workspaceId, digestB) })], binding.workspaceId)
  assert.equal(selectedStudioReturnRows(next, rows), undefined)
})

test('clipMediaReturn focuses an existing canvas tab instead of calling openTab again', async () => {
  const h = setup({ opened: true })
  const focused = []
  h.sidebarRight.focus = (tabId, options) => { focused.push({ tabId, options }) }
  const handle = await h.manager.prepare(request())
  assert.ok(handle)
  assert.equal(await handle.activate(), true)
  assert.equal(h.opens.length, 0)
  assert.deepEqual(focused, [{ tabId: CANVAS_TAB_ID, options: { reveal: true } }])
  h.manager.dispose()
})

test('clipMediaReturn syncs pageId and canvasWorkspaceId metadata when reusing a mounted canvas via focus', async () => {
  const previousWindow = globalThis.window
  const updates = []
  globalThis.window = {
    __omnimuxWorkbench: {
      updateTab(tabId, patch) { updates.push({ tabId, patch }) },
    },
  }
  const h = setup({ opened: true })
  const focused = []
  h.sidebarRight.focus = (tabId, options) => { focused.push({ tabId, options }) }
  h.manager.registerSeat(sessionId, CANVAS_TAB_ID, {
    read: () => ({
      tab: { id: CANVAS_TAB_ID, meta: { pageId: 'other-page', canvasWorkspaceId: 'ws_other', canvasSessionId: sessionId } },
      workspaceId: recentPage.canvasWorkspaceId,
      adapter: {},
    }),
  })
  try {
    const handle = await h.manager.prepare(request())
    assert.ok(handle)
    assert.equal(await handle.activate(), true)
    assert.equal(h.opens.length, 0)
    assert.deepEqual(focused, [{ tabId: CANVAS_TAB_ID, options: { reveal: true } }])
    assert.equal(updates.length, 1)
    assert.equal(updates[0].tabId, CANVAS_TAB_ID)
    assert.equal(updates[0].patch.meta.pageId, recentPage.id)
    assert.equal(updates[0].patch.meta.canvasWorkspaceId, recentPage.canvasWorkspaceId)
  } finally {
    h.manager.dispose()
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('clipMediaReturn refreshes stale canvasSessionId and leaves collapsed dock closed for floating canvas', async () => {
  const previousWindow = globalThis.window
  const updates = []
  let toggleCalls = 0
  // Exercise FloatLayer DOM structure ([data-dockkit-float] wrapping [data-sidebar-right-tab]) scoped by session.
  const dom = new JSDOM(`
    <div data-sidebar-right-session="${sessionId}">
      <div data-dockkit-float="pane-float">
        <div data-sidebar-right-tab="${CANVAS_TAB_ID}"></div>
      </div>
    </div>
  `)
  assert.equal(dom.window.document.querySelectorAll('[data-dockkit-float] [data-dockkit-content]').length, 0)
  globalThis.window = {
    document: dom.window.document,
    __omnimuxWorkbench: {
      updateTab(tabId, patch) { updates.push({ tabId, patch }) },
    },
  }
  const h = setup({ opened: true })
  h.sidebarRight.isExpanded = () => false
  h.sidebarRight.toggleExpanded = () => { toggleCalls += 1 }
  h.sidebarRight.focus = () => {}
  h.manager.registerSeat(sessionId, CANVAS_TAB_ID, {
    read: () => ({
      tab: { id: CANVAS_TAB_ID, meta: { pageId: recentPage.id, canvasWorkspaceId: recentPage.canvasWorkspaceId, canvasSessionId: 'stale-session' } },
      workspaceId: recentPage.canvasWorkspaceId,
      adapter: {},
    }),
  })
  try {
    const handle = await h.manager.prepare(request())
    assert.ok(handle)
    assert.equal(await handle.activate(), true)
    assert.equal(toggleCalls, 0)
    assert.equal(updates.length, 1)
    assert.equal(updates[0].patch.meta.canvasSessionId, sessionId)
  } finally {
    h.manager.dispose()
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})
