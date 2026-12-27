import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { renderToStaticMarkup } from 'react-dom/server'
import { BOT_TREE_SLOT, registerBotWorkspace } from './index.js'
import { loadSlotLedgerFixture } from '../../../tests/fixtures/slot-ledger.mjs'

// The production slot ledger is in the checked-in desktop runtime. Running
// it keeps cardinality, declaration ownership, and notification behavior real.
const { SlotCore } = await loadSlotLedgerFixture()

const SLOT = 'sidebar.workspaces'
const FLOW = 'sidebar.workspaces.directoryFlow'
const FLOW_ALIAS = 'omnimux.bots.projects.directoryFlow'
const HEADER_ALIAS = 'omnimux.bots.projects.header.action'
const ROW = 'sidebar.workspaces.session.row.action'
const ROW_ALIAS = 'omnimux.bots.projects.row.action'
const SINGLE = { kind: 'single', scope: 'root' }
const LIST = { kind: 'list', scope: 'root' }
const INLINE = { ...LIST, inline: true }
const NATIVE_CHILDREN = {
  [FLOW]: SINGLE,
  'sidebar.workspaces.header.action': LIST,
  [ROW]: LIST,
  'sidebar.session.row.leading': INLINE,
  'sidebar.session.row.trailing': INLINE,
  'sidebar.session.row.hover': LIST,
}
const RELEASE = { version: '0.4.0-alpha.2', commit: '22f5e5b' }
const settled = () => new Promise(resolve => setImmediate(resolve))

function observable(initial) {
  let value = initial
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(next) {
      value = next
      for (const listener of [...listeners]) listener()
    },
  }
}

class TestSlots extends SlotCore {
  inject(name, setup) {
    let dispose
    const sync = () => {
      dispose?.()
      dispose = this.spec(name) === undefined ? undefined : setup()
    }
    const unsubscribe = this.subscribeDeclaration(name, sync)
    sync()
    return () => {
      unsubscribe()
      dispose?.()
    }
  }
}

function fixture(release = RELEASE) {
  const slots = new TestSlots()
  const sectionScroller = () => () => ({ bindScrollerRef: () => {} })
  const nativeStore = { create: () => ({}) }
  const open = () => {}
  const startSession = () => {}
  const inject = () => ({ open, startSession, hooks: { directoryFlow: observable(true) } })
  const bots = observable({ ownedSessionIds: new Set(['bot-current', 'bot-old', 'bot-room']) })
  const workspaceA = Object.freeze({ workspaceId: 'ws-a', path: '/a', title: 'Same title', sessionIds: Object.freeze(['project', 'bot-current', 'bot-old']) })
  const workspaceB = Object.freeze({ workspaceId: 'ws-b', path: '/a/child', title: 'Same title', sessionIds: Object.freeze(['bot-current']) })
  const workspaceC = Object.freeze({ workspaceId: 'ws-c', path: '/a-other', title: 'Same title', sessionIds: Object.freeze([]) })
  const workspaces = observable(Object.freeze({
    items: Object.freeze([workspaceA, workspaceB, workspaceC]), phase: 'ready', state: 'idle', error: null,
    pinnedSessionIds: Object.freeze(['bot-current', 'project']), archivedSessionIds: Object.freeze(['bot-old', 'ungrouped']),
  }))
  const ids = Object.freeze(['project', 'ungrouped', 'bot-current', 'bot-old', 'bot-room'])
  const sessions = observable(Object.freeze({
    ids, byId: Object.freeze(Object.fromEntries(ids.map(id => [id, { id }]))),
    projectionsBySession: Object.freeze({ project: { values: {} }, 'bot-room': { values: {} } }), phase: 'ready',
  }))
  const ctx = {
    slots, locale: { resolveText: dict => dict.zh }, modules: { manifest: { release } },
    omnimuxBotsClient: bots, workspaces: { list: workspaces }, sessions: { list: sessions },
  }
  const renderNative = () => slots.register({
    name: SLOT, module: '@deepseek-ai/dsh-client-ui-workspace',
    children: NATIVE_CHILDREN, store: nativeStore, locale: 'workspace', inject,
  }, () => null)
  const renderShell = () => slots.register({
    name: 'root', children: { [SLOT]: { ...SINGLE, inject: { hooks: { sectionScroller } } } },
  }, () => null)
  return { ctx, slots, bots, workspaces, sessions, renderShell, renderNative, nativeStore, open, startSession }
}

function renderBotTree(slots) {
  return slots.register({ name: BOT_TREE_SLOT }, () => null)
}

function managedEntry(slots) {
  return slots.entriesOfSlot(SLOT)[0]
}

test('managed sidebar projects Bot ownership from all row sources without altering workspace identity or the Host lists', async () => {
  const { ctx, slots, bots, workspaces, sessions, renderShell, renderNative, nativeStore, startSession, open } = fixture()
  const dispose = registerBotWorkspace(ctx)
  renderShell()
  renderNative()
  await settled()
  const entry = managedEntry(slots)
  assert.equal(entry.store, nativeStore)
  assert.equal(entry.locale, 'workspace')
  const bindings = entry.inject()
  assert.equal(bindings.startSession, startSession)
  assert.equal(bindings.open, open)
  const view = bindings.hooks
  const rawWorkspaces = workspaces.getSnapshot()
  const rawSessions = sessions.getSnapshot()
  assert.equal(view.workspaces.getSnapshot(), rawWorkspaces)
  const removeTree = renderBotTree(slots)
  const projected = view.workspaces.getSnapshot()
  assert.deepEqual(projected.items.map(workspace => [workspace.workspaceId, workspace.path, workspace.title, workspace.sessionIds]), [
    ['ws-a', '/a', 'Same title', ['project']],
    ['ws-b', '/a/child', 'Same title', []],
    ['ws-c', '/a-other', 'Same title', []],
  ])
  assert.equal(projected.items[2], rawWorkspaces.items[2])
  assert.deepEqual(projected.pinnedSessionIds, ['project'])
  assert.deepEqual(projected.archivedSessionIds, ['ungrouped'])
  assert.deepEqual(view.sessions.getSnapshot().ids, ['project', 'ungrouped'])
  assert.deepEqual(Object.keys(view.sessions.getSnapshot().byId), ['project', 'ungrouped'])
  const projectedSessions = view.sessions.getSnapshot()
  const projectedOwnership = view.projectOwnership.getSnapshot()
  assert.deepEqual(projectedSessions.projectionsBySession, { project: { values: {} } })
  bots.set({ ownedSessionIds: ['bot-old', 'bot-room', 'bot-current'] })
  assert.equal(view.workspaces.getSnapshot(), projected)
  assert.equal(view.sessions.getSnapshot(), projectedSessions)
  assert.equal(view.projectOwnership.getSnapshot(), projectedOwnership)
  assert.equal(workspaces.getSnapshot(), rawWorkspaces)
  assert.equal(sessions.getSnapshot(), rawSessions)
  assert.equal(rawSessions.byId['bot-old'].id, 'bot-old')

  let observed = 0
  const stop = view.sessions.subscribe(() => { observed += 1 })
  bots.set({ ownedSessionIds: ['project', 'bot-room'] })
  assert.ok(observed > 0)
  assert.deepEqual(view.workspaces.getSnapshot().items[0].sessionIds, ['bot-current', 'bot-old'])
  assert.deepEqual(view.sessions.getSnapshot().ids, ['ungrouped', 'bot-current', 'bot-old'])
  stop()
  const before = observed
  removeTree()
  await settled()
  assert.equal(observed, before)
  assert.equal(view.workspaces.getSnapshot(), rawWorkspaces)
  assert.equal(view.sessions.getSnapshot(), rawSessions)
  dispose()
})

test('mirrors effective native directory and row contributions, preserving stable identities during late registration', async () => {
  const { ctx, slots, renderShell, renderNative } = fixture()
  renderShell()
  const disconnectNative = renderNative()
  const upstream = managedEntry(slots)
  const BrowserPicker = () => null
  const DesktopPicker = () => null
  const PinAction = () => null
  const browser = slots.register({ name: FLOW }, BrowserPicker)
  const pin = slots.register({ name: ROW, id: 'pin', order: 200 }, PinAction)
  const stop = registerBotWorkspace(ctx)
  let region = managedEntry(slots)
  assert.notEqual(region, upstream)
  assert.equal(slots.entriesOfSlot(FLOW_ALIAS)[0].component, BrowserPicker)
  const pinnedMirror = slots.entriesOfSlot(ROW_ALIAS)[0]
  assert.equal(pinnedMirror.component, PinAction)

  const nativePick = () => 'picked'
  const inject = () => ({ pick: nativePick })
  const handle = { create: () => ({}) }
  const desktop = slots.register({ name: FLOW, priority: -1, locale: 'directory', inject, store: handle }, DesktopPicker)
  await settled()
  const replacement = slots.entriesOfSlot(FLOW_ALIAS)[0]
  assert.equal(replacement.component, DesktopPicker)
  assert.equal(replacement.inject, inject)
  assert.equal(replacement.locale, 'directory')
  assert.equal(replacement.store, handle)
  assert.equal(replacement.options.priority, -1)
  assert.equal(slots.entriesOfSlot(ROW_ALIAS)[0], pinnedMirror)
  assert.equal(managedEntry(slots), region)

  desktop()
  await settled()
  assert.equal(slots.entriesOfSlot(FLOW_ALIAS)[0].component, BrowserPicker)
  assert.equal(managedEntry(slots), region)
  disconnectNative()
  await settled()
  assert.equal(slots.spec(BOT_TREE_SLOT), undefined)
  const disconnectReload = renderNative()
  await settled()
  const reloadedNative = slots.entries(SLOT).find(entry => entry.module === upstream.module)
  assert.ok(reloadedNative)
  assert.notEqual(managedEntry(slots), region)
  stop()
  assert.equal(managedEntry(slots), reloadedNative)
  assert.equal(slots.spec(FLOW_ALIAS), undefined)
  assert.ok(slots.spec(FLOW))
  browser()
  pin()
  disconnectReload()
})

test('passes native scroll and action bindings through in both sidebar widths', () => {
  const { ctx, slots, renderShell, nativeStore, open, startSession } = fixture()
  renderShell()
  const expandSidebar = () => {}
  const scroller = () => ({ bindScrollerRef: () => {} })
  const renderFactorySlot = () => null
  let nativeProps
  function Native(props) {
    nativeProps = props
    return createElement('main', null, props.t('section.workspaces'), props.t('section.sessions'))
  }
  slots.register({ name: SLOT, module: '@deepseek-ai/dsh-client-ui-workspace', children: NATIVE_CHILDREN,
    store: nativeStore, locale: 'workspace', inject: () => ({ open, startSession }) }, Native)
  const dispose = registerBotWorkspace(ctx)
  renderBotTree(slots)
  const entry = managedEntry(slots)
  const calls = []
  const renderSlot = (name, owner, options) => {
    calls.push({ name, owner, options })
    return owner.wide ? createElement('aside', null, 'Bots') : createElement('button', { 'aria-label': 'Bots' })
  }
  const props = {
    wide: true, expandSidebar, renderSlot, renderFactorySlot, t: key => key,
    useSectionScroller: scroller, startSession, open,
    useBotTreeAvailable: selector => selector(true),
    useProjectOwnership: selector => selector(new Set()),
  }
  const wideMarkup = renderToStaticMarkup(createElement(entry.component, props))
  assert.match(wideMarkup, /^<div class="omx-sidebar-split" data-omnimux-split-custom="0">/)
  assert.match(wideMarkup, /class="omx-sidebar-bots-pane"><aside>Bots<\/aside><\/div>/)
  assert.match(wideMarkup, /role="separator"[^>]*aria-orientation="horizontal"/)
  assert.match(wideMarkup, /class="omx-sidebar-projects-pane"><main>项目section\.sessions<\/main><\/div>/)
  assert.equal(nativeProps.useSectionScroller, scroller)
  assert.equal(nativeProps.renderFactorySlot, renderFactorySlot)
  assert.equal(nativeProps.startSession, startSession)
  assert.equal(nativeProps.open, open)
  assert.equal(nativeProps.expandSidebar, expandSidebar)
  assert.deepEqual(calls, [{ name: BOT_TREE_SLOT, owner: { wide: true, expandSidebar }, options: undefined }])
  nativeProps.renderSlot('sidebar.workspaces.header.action', { busy: false })
  assert.deepEqual(calls.at(-1), { name: HEADER_ALIAS, owner: { busy: false }, options: undefined })
  nativeProps.renderSlot(ROW, { sessionId: 'project' }, { only: 'pin' })
  assert.deepEqual(calls.at(-1), { name: ROW_ALIAS, owner: { sessionId: 'project' }, options: { only: 'pin' } })
  assert.equal(renderToStaticMarkup(createElement(entry.component, { ...props, wide: false })), '<button aria-label="Bots"></button><main>项目section.sessions</main>')
  assert.deepEqual(calls.at(-1), { name: BOT_TREE_SLOT, owner: { wide: false, expandSidebar }, options: undefined })
  assert.equal(nativeProps.wide, false)
  assert.equal(renderToStaticMarkup(createElement(entry.component, { ...props, useBotTreeAvailable: selector => selector(false) })), '<aside>Bots</aside><main>section.workspacessection.sessions</main>')
  dispose()
})

test('checks Project excerpts through the owner route even before Bot ownership or the tree is available', async t => {
  const { ctx, slots, bots, renderShell, nativeStore } = fixture()
  renderShell()
  const nativeFrame = { type: 'matches', items: [{ sessionId: 'bot-old', snippet: 'marker' }] }
  const complete = { type: 'done', hasMore: false, complete: true, available: true }
  const nativeSearch = async function* () { yield nativeFrame; yield complete }
  ctx.sessions.searchStream = nativeSearch
  let browserProps
  slots.register({
    name: SLOT, module: '@deepseek-ai/dsh-client-ui-workspace', children: NATIVE_CHILDREN,
    store: nativeStore, locale: 'workspace', inject: () => ({ searchSessions: nativeSearch, searchResultLimit: 20 }),
  }, props => { browserProps = props; return null })
  const native = managedEntry(slots)
  const dispose = registerBotWorkspace(ctx)
  const entry = managedEntry(slots)
  const bindings = entry.inject()
  function render() {
    renderToStaticMarkup(createElement(entry.component, {
      ...bindings, t: key => key, renderSlot: () => null, wide: true,
      useBotTreeAvailable: selector => selector(bindings.hooks.botTreeAvailable.getSnapshot()),
      useProjectOwnership: selector => selector(bindings.hooks.projectOwnership.getSnapshot()),
    }))
  }
  const items = [{ sessionId: 'project', field: 'prompt', snippet: 'marker', highlights: [{ start: 0, end: 6 }] }]
  const scopedResult = { items, available: true, complete: true, hasMore: false }
  const transport = t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ ok: true, result: scopedResult })))
  const controller = new AbortController()
  const searchRequest = { query: 'marker', archived: 'only', seen: ['elsewhere'], expanded: true, continuation: true }

  render()
  async function checkExcerpts() {
    assert.deepEqual(await Array.fromAsync(browserProps.searchSessions(searchRequest, controller.signal)), [
      { type: 'matches', items }, complete,
    ])
  }
  await checkExcerpts()
  const previous = bindings.hooks.projectOwnership.getSnapshot()
  bots.set({ ownedSessionIds: ['bot-old'] })
  assert.notEqual(bindings.hooks.projectOwnership.getSnapshot(), previous)
  const removeTree = renderBotTree(slots)
  render()
  assert.equal(browserProps.searchResultLimit, 20)
  await checkExcerpts()
  assert.equal(transport.mock.callCount(), 2)
  const [path, request] = transport.mock.calls[0].arguments
  assert.equal(path, '/omnimux/bots')
  assert.equal(request.signal, controller.signal)
  assert.deepEqual(JSON.parse(request.body), { action: 'searchProjects', request: searchRequest })
  assert.equal(ctx.sessions.searchStream, nativeSearch)
  assert.equal(native.inject().searchSessions, nativeSearch)

  const empty = []
  for (const phase of ['loading', 'error', 'ready']) {
    const before = bindings.hooks.projectOwnership.getSnapshot()
    bots.set({ phase, ownedSessionIds: empty })
    render()
    assert.notEqual(bindings.hooks.projectOwnership.getSnapshot(), before)
    await checkExcerpts()
  }
  removeTree()
  render()
  transport.mock.mockImplementationOnce(async () => new Response(null, { status: 503 }))
  assert.deepEqual(await Array.fromAsync(browserProps.searchSessions(searchRequest, controller.signal)), [
    { ...complete, available: false },
  ])
  transport.mock.mockImplementationOnce(async () => new Response(null, { status: 403 }))
  await assert.rejects(checkExcerpts(), /Project content search failed/)
  await checkExcerpts()
  dispose()
  assert.equal(managedEntry(slots).inject().searchSessions, nativeSearch)
})

test('a mounted Projects search retains its page reference across Bot service recovery and ownership changes', async t => {
  const dom = new JSDOM('<div id="root"></div>')
  assert.equal('window' in globalThis || 'document' in globalThis || 'IS_REACT_ACT_ENVIRONMENT' in globalThis, false)
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const root = createRoot(document.getElementById('root'))
  const { ctx, slots, bots, renderShell, nativeStore } = fixture()
  renderShell()
  let search
  slots.register({
    name: SLOT, module: '@deepseek-ai/dsh-client-ui-workspace', children: NATIVE_CHILDREN,
    store: nativeStore, locale: 'workspace', inject: () => ({}),
  }, props => { search = props.searchSessions; return null })
  const dispose = registerBotWorkspace(ctx)
  t.after(async () => {
    await act(async () => root.unmount())
    dispose()
    dom.window.close()
    delete globalThis.window
    delete globalThis.document
    delete globalThis.IS_REACT_ACT_ENVIRONMENT
  })
  const entry = managedEntry(slots)
  const { projectOwnership } = entry.inject().hooks
  const render = () => act(async () => root.render(createElement(entry.component, {
    wide: false, renderSlot: () => null, t: key => key,
    useBotTreeAvailable: selector => selector(false),
    useProjectOwnership: selector => selector(projectOwnership.getSnapshot()),
  })))
  const seen = Array.from({ length: 720 }, (_, i) => `session-00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
  const request = { query: 'marker', expanded: true, continuation: true, seen }
  assert.ok(Buffer.byteLength(JSON.stringify(request)) > 32768)
  const signal = new AbortController().signal
  let offset = 0
  const transport = t.mock.method(globalThis, 'fetch', async (_, options) => {
    assert.ok(Buffer.byteLength(options.body) < 256)
    const { request } = JSON.parse(options.body)
    if (offset > 0) assert.equal(request.cursor, String(offset))
    const items = seen.slice(offset, offset + (offset ? 100 : 20)).map(sessionId => ({ sessionId }))
    offset += items.length
    return Response.json({ ok: true, result: {
      items, available: true, complete: true, hasMore: items.length > 0, cursor: String(offset),
    } })
  })
  await render()
  await Array.fromAsync(search({ query: request.query }, signal))
  while (offset < seen.length) {
    await Array.fromAsync(search({ ...request, seen: seen.slice(0, offset) }, signal))
  }
  for (const snapshot of [
    { phase: 'error', ownedSessionIds: [] },
    { phase: 'ready', ownedSessionIds: [] },
    { phase: 'ready', ownedSessionIds: ['bot-new'] },
  ]) {
    const before = search
    bots.set(snapshot)
    await render()
    assert.notEqual(search, before)
    await Array.fromAsync(search(request, signal))
  }
  assert.equal(transport.mock.callCount(), 11)
})

test('unknown pin and unsupported child topology leave the native browser elected', async () => {
  const unsupported = fixture({ version: RELEASE.version, commit: 'abcdef0' })
  unsupported.renderShell()
  unsupported.renderNative()
  const nativeUnsupported = managedEntry(unsupported.slots)
  assert.equal(registerBotWorkspace(unsupported.ctx), undefined)
  assert.equal(managedEntry(unsupported.slots), nativeUnsupported)
  assert.equal(unsupported.slots.spec(BOT_TREE_SLOT), undefined)

  const { ctx, slots, renderShell, renderNative } = fixture()
  renderShell()
  renderNative()
  const native = managedEntry(slots)
  const removeNested = slots.register({ name: FLOW, children: { 'picker.unsupported': SINGLE } }, () => null)
  const stop = registerBotWorkspace(ctx)
  assert.equal(managedEntry(slots), native)
  removeNested()
  await settled()
  const managed = managedEntry(slots)
  assert.notEqual(managed, native)
  slots.reportEntryError(SLOT, managed, new Error('failed to render'), { abdicate: true })
  await settled()
  assert.equal(managedEntry(slots), native)
  assert.equal(slots.spec(BOT_TREE_SLOT), undefined)
  stop()
})

test('SM2: privateArchives sessionIds stay hidden from Projects workspaces & sessions until released', async () => {
  const { ctx, slots, bots, renderShell, renderNative } = fixture()
  const dispose = registerBotWorkspace(ctx)
  renderShell()
  renderNative()
  await settled()
  const removeTree = renderBotTree(slots)
  const view = managedEntry(slots).inject().hooks

  // Simulate snapshot containing deleted private Bot's archived sessions in ownedSessionIds
  bots.set({ ownedSessionIds: ['bot-current', 'bot-old', 'bot-room', 'project'] })
  assert.deepEqual(view.sessions.getSnapshot().ids, ['ungrouped'])
  assert.deepEqual(view.workspaces.getSnapshot().items[0].sessionIds, [])

  // Simulate confirmed archive release removing 'project' from ownedSessionIds
  bots.set({ ownedSessionIds: ['bot-current', 'bot-old', 'bot-room'] })
  assert.deepEqual(view.sessions.getSnapshot().ids, ['project', 'ungrouped'])
  assert.deepEqual(view.workspaces.getSnapshot().items[0].sessionIds, ['project'])

  removeTree()
  dispose()
})
