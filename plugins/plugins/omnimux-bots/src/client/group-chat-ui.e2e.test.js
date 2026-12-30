import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import fc from 'fast-check'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { JSDOM } from 'jsdom'
import { BOTS_ROOM_EVENT } from '../protocol.js'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../..')
const require = createRequire(import.meta.url)

async function compileM3ClientUiBundle() {
  const katexCssStub = {
    name: 'katex-css-stub',
    setup(build) {
      build.onResolve({ filter: /katex.*\.css$/ }, args => ({ path: args.path, namespace: 'katex-stub' }))
      build.onLoad({ filter: /.*/, namespace: 'katex-stub' }, () => ({ contents: '', loader: 'js' }))
    },
  }
  const result = await esbuild.build({
    absWorkingDir: here,
    stdin: {
      contents: `
        export { apply as applyPlugin } from './index.js'
        export { createBotClient } from './store.js'
        export { BotTree } from './tree.jsx'
        export { GroupChatView, RoomConversationHost } from './GroupChatView.jsx'
        export { GroupDrawer } from './GroupDrawer.jsx'
        export { MentionInput } from './MentionInput.jsx'
        export { GroupFormModal, DeleteGroupConfirmModal } from './commands.jsx'
        export { zh, en } from './locales.js'
      `,
      resolveDir: here,
      loader: 'js',
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.css': 'text', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty' },
    plugins: [dshPrimitivesForTest(), katexCssStub],
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
    nodePaths: [join(repoRoot, 'node_modules'), join(here, '../../node_modules')],
    logLevel: 'silent',
  })
  return result.outputFiles[0].text
}

const BUNDLE_CODE = await compileM3ClientUiBundle()

function mountM3Harness(t, {
  initialSnapshot,
  ledgerPages = {},
  viewportWidth = 1280,
  routeHandler,
} = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  })
  const prevGlobals = new Map()
  const setGlobal = (key, val) => {
    prevGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true })
  }

  dom.window.innerWidth = viewportWidth
  dom.window.innerHeight = 900
  dom.window.matchMedia = () => ({
    matches: false,
    media: '',
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  })
  dom.window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  const rafTimers = new Set()
  dom.window.requestAnimationFrame = cb => {
    const id = setTimeout(() => {
      rafTimers.delete(id)
      cb(Date.now())
    }, 0)
    rafTimers.add(id)
    return id
  }
  dom.window.cancelAnimationFrame = id => {
    clearTimeout(id)
    rafTimers.delete(id)
  }

  setGlobal('window', dom.window)
  setGlobal('document', dom.window.document)
  setGlobal('Node', dom.window.Node)
  setGlobal('Element', dom.window.Element)
  setGlobal('HTMLElement', dom.window.HTMLElement)
  setGlobal('HTMLInputElement', dom.window.HTMLInputElement)
  setGlobal('HTMLTextAreaElement', dom.window.HTMLTextAreaElement)
  setGlobal('HTMLButtonElement', dom.window.HTMLButtonElement)
  setGlobal('KeyboardEvent', dom.window.KeyboardEvent)
  setGlobal('MouseEvent', dom.window.MouseEvent)
  setGlobal('Event', dom.window.Event)
  setGlobal('MutationObserver', dom.window.MutationObserver)
  setGlobal('ResizeObserver', dom.window.ResizeObserver)
  setGlobal('matchMedia', dom.window.matchMedia)
  setGlobal('getComputedStyle', dom.window.getComputedStyle.bind(dom.window))
  setGlobal('requestAnimationFrame', dom.window.requestAnimationFrame)
  setGlobal('cancelAnimationFrame', dom.window.cancelAnimationFrame)
  setGlobal('sessionStorage', dom.window.sessionStorage)
  try {
    setGlobal('navigator', dom.window.navigator)
  } catch {
    // Non-configurable in some environments
  }

  const React = require('react')
  const ReactDOMClient = require('react-dom/client')
  const ReactDOM = require('react-dom')
  const jsxRuntime = require('react/jsx-runtime')
  const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
  globalThis.IS_REACT_ACT_ENVIRONMENT = true

  const mod = { exports: {} }
  const localRequire = id => {
    if (id === 'react') return React
    if (id === 'react/jsx-runtime') return jsxRuntime
    if (id === 'react-dom') return ReactDOM
    if (id === 'react-dom/client') return ReactDOMClient
    return require(id)
  }
  const fn = new Function('module', 'exports', 'require', BUNDLE_CODE)
  fn(mod, mod.exports, localRequire)
  const ui = mod.exports

  let snapshot = structuredClone(initialSnapshot ?? {
    revision: 1,
    bots: [
      { id: 'bot-main', name: '主编', role: 'Lead', color: 'green', sessionId: 's-main', workDir: '/projects/launch', segments: [], tasks: [] },
      { id: 'bot-visual', name: '视觉编辑', role: 'Visual', color: 'blue', sessionId: 's-visual', workDir: '/projects/launch', segments: [], tasks: [] },
      { id: 'bot-hidden', name: '隐私顾问', role: 'Private', private: true, sessionId: 's-priv', workDir: '/projects/launch', segments: [], tasks: [] },
    ],
    mainBotIds: ['bot-main'],
    sections: [{ id: 'sec-1', name: '创作组', order: 0 }],
    rooms: [
      {
        id: 'room-1',
        name: '宣发讨论群',
        members: ['bot-main', 'bot-visual'],
        admin: 'bot-main',
        mode: 'admin',
        notice: '请优先对齐开场视觉与旁白节奏',
        workDir: '/projects/launch',
        extraDirs: [],
        permission: 'ask',
        sectionId: 'sec-1',
        seq: 3,
        tasks: {
          'gt-1': {
            id: 'gt-1',
            botId: 'bot-visual',
            goal: '输出暖色系封面',
            status: 'blocked',
            blocked: { cause: '等待用户授权导出目录' },
            notes: [{ at: 1700000100000, by: '主编', text: '优先暖光' }],
          },
        },
        todos: [
          { id: 'td-1', text: '确认 16:9 尺寸', done: false },
          { id: 'td-2', text: '校准品牌词', done: true },
        ],
        goal: {
          id: 'goal-1',
          title: '首支成片定稿',
          objective: '完成文案与分镜评审',
          status: 'active',
          current: 0,
          stages: [
            { id: 'st-1', title: '分镜对齐', status: 'active', tasks: [] },
          ],
        },
      },
    ],
    roomRows: [
      {
        id: 'room-1',
        name: '宣发讨论群',
        memberCount: 2,
        members: ['bot-main', 'bot-visual'],
        admin: 'bot-main',
        mode: 'admin',
        seq: 3,
        activeSpeakers: [{ botId: 'bot-visual', startedAt: 1700000100000 }],
        goalStatus: 'active',
      },
    ],
    privateArchives: [],
    prefs: {},
    ownedSessionIds: ['s-main', 's-visual'],
    blockedSessionIds: [],
    readOnly: false,
    tasks: [],
    works: [],
    pausedWorks: [
      {
        id: 'w-room-1',
        ref: 'W7',
        from: 'bot-main',
        fromName: '主编',
        to: 'bot-visual',
        toName: '视觉编辑',
        reason: 'idle_loop',
        goal: '继续推进分镜迭代',
        roomId: 'room-1',
        at: 1700000120000,
      },
    ],
    waiting: {},
    approvals: [
      {
        id: 'app-room-1',
        sessionId: 's-hidden-v',
        botId: 'bot-visual',
        roomId: 'room-1',
        toolName: 'write_file',
        displayReason: { zh: '写入分镜配置至 /projects/launch/scene.json', en: 'Write scene.json' },
        answerable: true,
      },
    ],
  })

  const listeners = new Map()
  const events = {
    subscribe(topic, fn2) {
      if (!listeners.has(topic)) listeners.set(topic, new Set())
      listeners.get(topic).add(fn2)
      return () => listeners.get(topic)?.delete(fn2)
    },
    emit(topic, payload) {
      for (const fn2 of listeners.get(topic) ?? []) fn2(payload)
    },
  }

  const requests = []
  let groupMemEntries = [
    { scope: 'group', file: 'MEMORY.md', topic: null, text: '群聊先对齐分镜再出图', id: 'gm-1', added: '2026-12-02', until: null, pinned: 'user', source: 'memory panel', by: 'user', expired: false },
  ]
  let groupMemHistory = [
    { id: 'gh-1', time: '2026-12-02T09:00:00Z', op: 'add', scope: 'group', text: '群聊先对齐分镜再出图', by: 'user', restored: false },
  ]
  function buildGroupMemView(roomId = 'room-1') {
    return {
      roomId,
      entries: structuredClone(groupMemEntries),
      sizes: { group: groupMemEntries.reduce((s, e) => s + e.text.length, 0) },
      limits: { entry: 300, group: 12000, bot: 8000, team: 4000, topic: 16000, topics: 40 },
      summary: { text: '## 群聊规范\n- 群聊先对齐分镜再出图', at: Date.now() - 60000 },
      fresh: true,
      summarizing: false,
      tidy: null,
      keys: { group: `group:${roomId}` },
      places: [
        { key: 'bot:bot-main', kind: 'bot', name: '主编' },
        { key: `group:${roomId}`, kind: 'group', name: '宣发讨论群' },
      ],
      memoryAutoRecall: true,
      error: null,
    }
  }
  async function fetcher(path, options = {}) {
    const method = options.method ?? 'GET'
    const body = options.body ? JSON.parse(options.body) : undefined
    requests.push({ path: String(path), method, body })

    if (routeHandler) {
      const handled = await routeHandler({ path: String(path), method, body, snapshot })
      if (handled) {
        if (handled.snapshot) snapshot = handled.snapshot
        return Response.json(handled.json, { status: handled.status ?? 200 })
      }
    }

    if (String(path) === '/omnimux/bots' && method === 'GET') {
      return Response.json({ ok: true, snapshot: structuredClone(snapshot) })
    }
    if (String(path).startsWith('/omnimux/bots/catalogs')) {
      return Response.json({
        ok: true,
        result: {
          models: [{ ref: 'deepseek/deepseek-chat', label: 'DeepSeek Chat', selectable: true }],
          agentPresets: [{ id: 'editorial', name: 'Editorial' }],
          permissions: { options: [{ value: 'ask', name: 'Ask' }], defaultPreset: 'ask' },
        },
      })
    }
    if (String(path).startsWith('/omnimux/bots/memory/history') && method === 'GET') {
      return Response.json({ ok: true, result: { rows: structuredClone(groupMemHistory), more: null } })
    }
    if (String(path).startsWith('/omnimux/bots/memory') && method === 'GET') {
      const qs = new URLSearchParams(String(path).split('?')[1] ?? '')
      return Response.json({ ok: true, result: buildGroupMemView(qs.get('roomId') ?? 'room-1') })
    }
    if (String(path) === '/omnimux/bots/memory/add' && method === 'POST') {
      groupMemEntries.push({
        scope: 'group',
        file: body?.topic ? `${body.topic}.md` : 'MEMORY.md',
        topic: body?.topic || null,
        text: body?.text,
        id: `gm-${groupMemEntries.length + 1}`,
        added: '2026-12-03',
        until: null,
        pinned: null,
        source: 'memory panel',
        by: 'user',
        expired: false,
      })
      groupMemHistory.unshift({ id: `gh-${groupMemHistory.length + 1}`, time: '2026-12-03T10:00:00Z', op: 'add', scope: 'group', text: body?.text, by: 'user', restored: false })
      return Response.json({ ok: true, result: buildGroupMemView(body?.roomId ?? 'room-1') })
    }
    if (String(path) === '/omnimux/bots/memory/restore' && method === 'POST') {
      for (const r of groupMemHistory) {
        if (r.id === body?.id) r.restored = true
      }
      return Response.json({ ok: true, result: buildGroupMemView(body?.roomId ?? 'room-1') })
    }
    if (String(path) === '/omnimux/bots/memory/ask' && method === 'POST') {
      return Response.json({
        ok: true,
        result: {
          reply: '已更新群聊协作记忆。',
          changes: [{ op: 'add', scope: 'group', text: '成片保留独立音轨', ok: true }],
          view: buildGroupMemView(body?.roomId ?? 'room-1'),
        },
      })
    }
    if (String(path).startsWith('/omnimux/bots/groups/room-1/rows')) {
      const page = String(path).includes('beforeSeq=2')
        ? (ledgerPages.older ?? { roomId: 'room-1', seq: 1, rows: [{ seq: 1, ts: 1700000005000, from: 'system', fromName: 'OmniMux Bots', kind: 'notice', reason: 'goal', text: 'Earlier stage created', route: { kind: 'visible' } }], hasMore: false })
        : (ledgerPages.initial ?? {
            roomId: 'room-1',
            seq: 3,
            rows: [
              { seq: 2, ts: 1700000010000, from: 'user', fromName: 'User', text: '@视觉编辑 请给初版分镜', route: { kind: 'invite', to: ['bot-visual'] } },
              { seq: 3, ts: 1700000020000, from: 'bot-visual', fromName: '视觉编辑', text: '收到，**配色稿**已更新，请 @主编 查收 <script>window.__xss=1</script>', lateReply: true, route: { kind: 'visible' } },
            ],
            hasMore: true,
          })
      return Response.json({ ok: true, result: page })
    }
    if (String(path) === '/omnimux/bots/groups' && method === 'POST') {
      const created = {
        id: 'room-created',
        name: body?.name || '新建群',
        members: body?.members ?? ['bot-main', 'bot-visual'],
        admin: body?.admin,
        mode: body?.mode ?? 'everyone',
        workDir: body?.workDir ?? '/projects/launch',
        seq: 0,
        tasks: {},
        todos: [],
      }
      snapshot.rooms.push(created)
      snapshot.roomRows.push({
        id: created.id,
        name: created.name,
        memberCount: created.members.length,
        members: created.members,
        seq: 0,
        activeSpeakers: [],
      })
      return Response.json({ ok: true, result: created })
    }
    if (String(path).startsWith('/omnimux/bots/groups/') && method === 'DELETE') {
      const deletedId = decodeURIComponent(String(path).split('/').pop())
      snapshot.rooms = snapshot.rooms.filter(r => r.id !== deletedId)
      snapshot.roomRows = snapshot.roomRows.filter(r => r.id !== deletedId)
      return Response.json({ ok: true, result: { deleted: deletedId } })
    }
    return Response.json({ ok: true, result: { ok: true } })
  }

  const client = ui.createBotClient({ events, fetcher, readStorage: () => undefined })
  let panelState = { activePanelId: 'omnimux-bots:room' }
  const panelListeners = new Set()
  const panelBridge = {
    getSnapshot: () => panelState,
    subscribe(fn2) {
      panelListeners.add(fn2)
      return () => panelListeners.delete(fn2)
    },
  }
  function setPanel(nextId) {
    panelState = { activePanelId: nextId }
    for (const fn2 of panelListeners) fn2()
  }

  let activeSessionId = 's-main'
  const openedSessions = []
  const openedRooms = []
  let closedCount = 0

  const workspacesStore = { getSnapshot: () => ({ items: [{ workspaceId: 'ws-1', title: 'Lantern', path: '/projects/launch' }] }), subscribe: () => () => {} }
  const sessionsStore = { getSnapshot: () => ({ ids: ['s-main'], byId: { 's-main': { retainedBy: { mainView: 1 } } } }), subscribe: () => () => {} }
  const statusStore = { getSnapshot: () => new Map(), subscribe: () => () => {} }
  const translate = (key, params = {}) => String(ui.zh[key] ?? ui.en[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => params[k] ?? '')

  const container = dom.window.document.getElementById('root')
  const root = ReactDOMClient.createRoot(container)

  function setValue(input, value) {
    const proto = input instanceof dom.window.HTMLTextAreaElement
      ? dom.window.HTMLTextAreaElement.prototype
      : dom.window.HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    setter.call(input, value)
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  }

  async function flush() {
    await React.act(async () => {
      await new Promise(r => setTimeout(r, 20))
    })
  }

  function dispose() {
    React.act(() => root.unmount())
    client.dispose()
    for (const timer of rafTimers) clearTimeout(timer)
    dom.window.close()
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv
    for (const [key, desc] of prevGlobals.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else delete globalThis[key]
    }
  }
  t?.after(dispose)

  return {
    ui,
    React,
    dispose,
    dom,
    container,
    root,
    client,
    events,
    requests,
    panelBridge,
    setPanel,
    openedSessions,
    openedRooms,
    get closedCount() { return closedCount },
    get activeSessionId() { return activeSessionId },
    translate,
    workspacesStore,
    sessionsStore,
    statusStore,
    setValue,
    flush,
    act: React.act,
    openSession: sid => { activeSessionId = sid; openedSessions.push(sid); setPanel(null) },
    openRoom: rid => { if (rid) client.setActiveRoomId(rid); openedRooms.push(rid); setPanel('omnimux-bots:room') },
    closeRoom: () => { closedCount += 1; setPanel(null) },
  }
}

test('applyPlugin registers main keyed slot unconditionally and bridges async layout panelInfo', async t => {
  const h = mountM3Harness(t)
  const slotRegistrations = []
  let layoutPanelState = { activePanelId: null }
  const layoutListeners = new Set()
  const selectedPanels = []
  let injectLayoutCb

  const fakeSlots = {
    inject: (_name, fn2) => {
      const dispose = fn2()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    register: (entry, component) => {
      slotRegistrations.push({ entry, component })
      return () => {}
    },
  }

  const fakeCtx = {
    effect: fn2 => fn2() ?? (() => {}),
    locale: { bind: () => key => key, register: () => () => {} },
    omnimuxHubEventClient: h.events,
    uiWorkspace: { openSession: () => {} },
    reflect: { provide: () => () => {} },
    slots: fakeSlots,
    inject: (deps, fn2) => {
      if (deps.length === 1 && deps[0] === 'layout') {
        injectLayoutCb = fn2
      }
      return () => {}
    },
  }

  h.ui.applyPlugin(fakeCtx)

  const mainSlot = slotRegistrations.find(s => s.entry.name === 'main')
  assert.ok(mainSlot, 'main slot must register unconditionally without blocking on layout')
  assert.equal(mainSlot.entry.key, 'omnimux-bots:room')
  assert.equal(mainSlot.entry.id, 'omnimux-bots:room')
  assert.equal(typeof mainSlot.component, 'function')
  assert.equal(mainSlot.component.name, 'LazyBotsView')

  // Missing layout in unit/E2E test must not throw
  assert.doesNotThrow(() => injectLayoutCb({}))

  // Real async layout scope updates panelBridge and routes openRoom/closeRoom
  injectLayoutCb({
    effect: () => () => {},
    layout: {
      panelInfo: {
        getSnapshot: () => layoutPanelState,
        subscribe: fn2 => { layoutListeners.add(fn2); return () => layoutListeners.delete(fn2) },
      },
      selectPanel: id => {
        selectedPanels.push(id)
        layoutPanelState = { activePanelId: id }
        for (const fn2 of layoutListeners) fn2()
      },
    },
  })

  const injected = mainSlot.entry.inject()
  assert.equal(injected.hooks.panelInfo.getSnapshot().activePanelId, null)
  injected.openRoom('room-1')
  assert.deepEqual(selectedPanels, ['omnimux-bots:room'])
  assert.equal(injected.hooks.panelInfo.getSnapshot().activePanelId, 'omnimux-bots:room')
  assert.equal(injected.botsClient.getActiveRoomId(), 'room-1')
  injected.closeRoom()
  assert.deepEqual(selectedPanels, ['omnimux-bots:room', null])
  assert.equal(injected.hooks.panelInfo.getSnapshot().activePanelId, null)
})

test('BotTree disables Create Group button when fewer than 2 non-private Bots exist', async t => {
  const fewBotsSnapshot = {
    revision: 1,
    bots: [
      { id: 'b1', name: 'Sole Lead', sessionId: 's-1', workDir: '/p', segments: [], tasks: [] },
      { id: 'b-priv', name: 'Hidden', private: true, sessionId: 's-p', workDir: '/p', segments: [], tasks: [] },
    ],
    mainBotIds: ['b1'],
    sections: [],
    rooms: [],
    roomRows: [],
    privateArchives: [],
    prefs: {},
    ownedSessionIds: ['s-1'],
    blockedSessionIds: [],
    readOnly: false,
    tasks: [],
    works: [],
    pausedWorks: [],
    waiting: {},
    approvals: [],
  }

  const hFew = mountM3Harness(t, { initialSnapshot: fewBotsSnapshot })
  await hFew.client.refresh()
  function TreeOnly() {
    const snap = hFew.React.useSyncExternalStore(hFew.client.subscribe, hFew.client.getSnapshot)
    const panel = hFew.React.useSyncExternalStore(hFew.panelBridge.subscribe, hFew.panelBridge.getSnapshot)
    return hFew.React.createElement(hFew.ui.BotTree, {
      t: hFew.translate,
      wide: true,
      expandSidebar: () => {},
      useBots: sel => sel(snap),
      usePanelInfo: sel => sel(panel),
      panelBridge: hFew.panelBridge,
      botsClient: hFew.client,
      useSessions: sel => sel(hFew.sessionsStore.getSnapshot()),
      useWorkspaces: sel => sel(hFew.workspacesStore.getSnapshot()),
      useSessionStatus: sel => sel(hFew.statusStore.getSnapshot()),
      run: hFew.client.run,
      refresh: hFew.client.refresh,
      openSession: hFew.openSession,
      openRoom: hFew.openRoom,
      createGroup: hFew.client.createGroup,
      readCatalogs: hFew.client.readCatalogs,
    })
  }
  await hFew.act(async () => { hFew.root.render(hFew.React.createElement(TreeOnly)) })
  await hFew.flush()
  const menuTriggerFew = hFew.container.querySelector('button[aria-label="新建"]')
  assert.ok(menuTriggerFew)
  await hFew.act(async () => { menuTriggerFew.click() })
  await hFew.flush()
  const disabledCreateBtn = hFew.dom.window.document.querySelector('.omx-bot-create-menu [role="menuitem"][aria-label="新建群聊"]')
  assert.ok(disabledCreateBtn)
  assert.equal(disabledCreateBtn.disabled, true)
  await hFew.dispose()
})

test('BotTree renders Bots and Groups side-by-side, creates Group via modal, and switches aria-current', async t => {
  const h = mountM3Harness(t)
  await h.client.refresh()
  function TreeFull() {
    const snap = h.React.useSyncExternalStore(h.client.subscribe, h.client.getSnapshot)
    const panel = h.React.useSyncExternalStore(h.panelBridge.subscribe, h.panelBridge.getSnapshot)
    return h.React.createElement(h.ui.BotTree, {
      t: h.translate,
      wide: true,
      expandSidebar: () => {},
      useBots: sel => sel(snap),
      usePanelInfo: sel => sel(panel),
      panelBridge: h.panelBridge,
      botsClient: h.client,
      useSessions: sel => sel(h.sessionsStore.getSnapshot()),
      useWorkspaces: sel => sel(h.workspacesStore.getSnapshot()),
      useSessionStatus: sel => sel(h.statusStore.getSnapshot()),
      run: h.client.run,
      refresh: h.client.refresh,
      openSession: h.openSession,
      openRoom: h.openRoom,
      createGroup: h.client.createGroup,
      readCatalogs: h.client.readCatalogs,
    })
  }
  h.client.setActiveRoomId('room-1')
  h.setPanel('omnimux-bots:room')
  await h.act(async () => { h.root.render(h.React.createElement(TreeFull)) })
  await h.flush()

  // With room active, Group row holds aria-current="page" and NO Bot row holds aria-current="page"
  const activeNavRows = [...h.container.querySelectorAll('[aria-current="page"]')]
  assert.equal(activeNavRows.length, 1)
  assert.match(activeNavRows[0].textContent, /宣发讨论群/)
  assert.equal(activeNavRows[0].getAttribute('data-row-kind'), 'group')
  assert.equal(h.container.querySelectorAll('.omx-bots-tree').length, 1)
  assert.equal(h.container.querySelectorAll('.omx-groups-tree').length, 0)
  const treeStack = h.container.querySelector('.omx-bots-tree-stack')
  assert.equal([...treeStack.children].filter(el => el.tagName === 'SECTION').length, 1)
  const sectionBlock = h.container.querySelector('.omx-bot-section-block')
  assert.ok(sectionBlock)
  assert.equal(sectionBlock.getAttribute('data-color'), null)
  assert.equal(sectionBlock.getAttribute('data-collapsed'), 'false')
  assert.equal(h.container.querySelector(`[data-bot-parent-folder="${sectionBlock.getAttribute('data-section-id')}"] [data-row-kind="group"]`)?.getAttribute('data-room-id'), 'room-1')
  const ungroupedFirst = [...h.container.querySelectorAll('.omx-bots-scroll > [data-row-kind="bot"], .omx-bots-scroll > [data-row-kind="group"]')][0]
  assert.equal(ungroupedFirst?.getAttribute('data-row-kind'), 'bot')
  assert.match(ungroupedFirst?.textContent ?? '', /主编/)
  assert.equal(ungroupedFirst?.querySelector('.omx-bot-row-top .omx-bot-role-tag'), null)
  assert.equal(h.container.textContent.includes('\u00b7'), false)

  // Open unified + menu and click New group to open GroupFormModal
  const createMenuTrigger = h.container.querySelector('button[aria-label="新建"]')
  await h.act(async () => { createMenuTrigger.click() })
  await h.flush()
  const createBtn = h.dom.window.document.querySelector('.omx-bot-create-menu [role="menuitem"][aria-label="新建群聊"]')
  assert.equal(createBtn.disabled, false)
  await h.act(async () => { createBtn.click() })
  await h.flush()

  const dialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.ok(dialog)
  const nameInput = dialog.querySelector('input[placeholder*="留空则按成员"]')
  await h.act(async () => { h.setValue(nameInput, '产品评审群') })
  const submitBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent.trim() === '新建群聊')
  await h.act(async () => { submitBtn.click() })
  await h.flush()

  const createReq = h.requests.find(r => r.path === '/omnimux/bots/groups' && r.method === 'POST')
  assert.ok(createReq)
  assert.equal(createReq.body.name, '产品评审群')
  assert.deepEqual(createReq.body.members, ['bot-main', 'bot-visual'])
  assert.equal(h.openedRooms.at(-1), 'room-created')
})

test('GroupChatView, MentionInput, approvals/pauses, live streaming, and all 4 GroupDrawer tabs execute full M3 lifecycle', async t => {
  const h = mountM3Harness(t)
  await h.client.refresh()
  h.client.setActiveRoomId('room-1')

  function StageApp() {
    const snap = h.React.useSyncExternalStore(h.client.subscribe, h.client.getSnapshot)
    return h.React.createElement(h.ui.GroupChatView, {
      t: h.translate,
      useBots: sel => sel(snap),
      hooks: { bots: h.client, panelInfo: h.panelBridge },
      botsClient: h.client,
      readCatalogs: h.client.readCatalogs,
      closeRoom: h.closeRoom,
    })
  }

  await h.act(async () => { h.root.render(h.React.createElement(StageApp)) })
  await h.flush()

  const stage = h.container.querySelector('.omx-room-stage[data-panel-id="omnimux-bots:room"]')
  assert.ok(stage)
  assert.equal(stage.textContent.includes('\u00b7'), false)

  // Verify ledger loaded & XSS stripped safely + zero-echo mention tooltip & lateReply badges rendered
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/groups/room-1/rows?limit=40'))
  assert.equal(stage.querySelectorAll('script').length, 0)
  const zeroEchoMention = stage.querySelector('mark.omx-room-mention[data-zero-echo="true"]')
  assert.ok(zeroEchoMention)
  assert.match(zeroEchoMention.getAttribute('title') ?? '', /视觉提及/)
  assert.equal(stage.querySelector('.omx-room-zero-echo'), null)
  assert.match(stage.textContent, /迟到回复/)

  // Load earlier messages via pagination button (beforeSeq=2)
  const earlierBtn = [...stage.querySelectorAll('button')].find(b => b.textContent.trim() === '加载更早消息')
  assert.ok(earlierBtn)
  await h.act(async () => { earlierBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/groups/room-1/rows?beforeSeq=2&limit=40'))
  assert.match(stage.textContent, /Earlier stage created/)

  // Live BOTS_ROOM_EVENT row append without duplicate + live speaker update
  await h.act(async () => {
    h.events.emit(BOTS_ROOM_EVENT, {
      payload: {
        type: 'room-row',
        roomId: 'room-1',
        row: { seq: 4, ts: 1700000030000, from: 'bot-main', fromName: '主编', text: '流式消息已送达', route: { kind: 'visible' } },
      },
    })
  })
  assert.match(stage.textContent, /流式消息已送达/)

  // Per-member Stop & Stop All
  const stopVisualBtn = stage.querySelector('button[aria-label="停止 视觉编辑"]')
  assert.ok(stopVisualBtn)
  await h.act(async () => { stopVisualBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/groups/room-1/stop' && r.body?.botId === 'bot-visual'))

  const stopAllBtn = [...stage.querySelectorAll('button')].find(b => b.textContent.trim() === '全部停止')
  await h.act(async () => { stopAllBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/groups/room-1/stop' && r.body?.botId === undefined))

  // Inline approval resolve + paused work resume & cancel
  const allowBtn = [...stage.querySelectorAll('button')].find(b => b.textContent.trim() === '允许一次')
  await h.act(async () => { allowBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/approvals/app-room-1/resolve' && r.body?.decision === 'allowed-once'))

  const resumeBtn = [...stage.querySelectorAll('button')].find(b => b.textContent.trim() === '继续执行')
  await h.act(async () => { resumeBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/works/w-room-1/resume' && r.body?.resumeChain === true))

  // @ mention popover portaled to document.body + keyboard selection + send post
  const mentionBtn = [...stage.querySelectorAll('button')].find(b => b.textContent.trim() === '@ 成员')
  await h.act(async () => { mentionBtn.click() })
  await h.flush()
  const popover = h.dom.window.document.querySelector('.omx-mention-popover')
  assert.ok(popover)
  assert.equal(popover.parentElement, h.dom.window.document.body)

  const textarea = stage.querySelector('textarea.omx-room-textarea')
  await h.act(async () => {
    textarea.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    textarea.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  assert.match(textarea.value, /@/)
  await h.act(async () => { h.setValue(textarea, '@视觉编辑 开始出图') })
  const sendBtn = [...stage.querySelectorAll('button')].find(b => b.textContent.trim() === '发送')
  await h.act(async () => {
    sendBtn.click()
    sendBtn.click()
  })
  await h.flush()
  const postCalls = h.requests.filter(r => r.path === '/omnimux/bots/groups/room-1/post')
  assert.equal(postCalls.length, 1)
  assert.equal(postCalls[0].body.text, '@视觉编辑 开始出图')

  // GroupDrawer Tabs: 成员与设置 (Goal + PATCH + Delete) -> 群任务板 -> 共享待办 -> 群记忆
  const pauseGoalBtn = [...stage.querySelectorAll('button')].find(b => b.textContent.trim() === '暂停目标')
  await h.act(async () => { pauseGoalBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/groups/room-1/goal' && r.body?.action === 'pause'))

  // Live auto-save PATCH on reply mode change (bottom Save button removed in Wave 2)
  assert.equal([...stage.querySelectorAll('.omx-room-drawer button')].find(b => b.textContent.trim() === '保存'), undefined)
  const replyModeTrigger = stage.querySelector('.omx-room-drawer [aria-label="回复策略"]')
  assert.ok(replyModeTrigger)
  await h.act(async () => { replyModeTrigger.click() })
  await h.flush()
  const adminReplyOpt = [...h.dom.window.document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button')]
    .find(el => el.textContent.includes('管理员先答'))
  assert.ok(adminReplyOpt)
  await h.act(async () => { adminReplyOpt.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/groups/room-1' && r.method === 'PATCH'))

  // Switch to 群任务板 tab
  const tasksTab = [...stage.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('群任务板'))
  await h.act(async () => { tasksTab.click() })
  await h.flush()
  assert.match(stage.textContent, /输出暖色系封面/)
  assert.match(stage.textContent, /等待用户授权导出目录/)
  const noteInput = stage.querySelector('input[placeholder="输入任务补充说明"]')
  await h.act(async () => { h.setValue(noteInput, '请先导出低分样图') })
  const addNoteBtn = [...stage.querySelectorAll('.omx-room-drawer button')].find(b => b.textContent.trim() === '补充备注')
  await h.act(async () => { addNoteBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/groups/room-1/tasks' && r.body?.action === 'note' && r.body?.id === 'gt-1' && r.body?.botId === 'bot-visual'))
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/groups/room-1/tasks' && r.body?.action === 'note' && r.body?.id === 'gt-1' && r.body?.by === 'user'))
  const cancelTaskBtn = [...stage.querySelectorAll('.omx-room-drawer button')].find(b => b.textContent.trim() === '取消任务')
  assert.ok(cancelTaskBtn)
  await h.act(async () => { cancelTaskBtn.click() })
  await h.flush()
  assert.equal(h.requests.some(r => r.path === '/omnimux/bots/groups/room-1/tasks' && r.body?.action === 'cancel'), false)
  const confirmCancelBtn = [...stage.querySelectorAll('.omx-room-drawer button')].find(b => b.textContent.trim() === '确认取消')
  assert.ok(confirmCancelBtn)
  await h.act(async () => { confirmCancelBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/groups/room-1/tasks' && r.body?.action === 'cancel' && r.body?.id === 'gt-1' && r.body?.bot === 'bot-visual'))

  // Switch to 共享待办 tab
  const todosTab = [...stage.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('共享待办'))
  await h.act(async () => { todosTab.click() })
  await h.flush()
  const todoInput = stage.querySelector('input[placeholder="新增共享待办…"]')
  await h.act(async () => { h.setValue(todoInput, '核验终版画幅') })
  const addTodoBtn = [...stage.querySelectorAll('.omx-room-drawer button')].find(b => b.textContent.trim() === '添加')
  await h.act(async () => { addTodoBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/groups/room-1/todos' && r.body?.action === 'add' && r.body?.text === '核验终版画幅'))

  // Switch to 群记忆 tab (live GroupDrawer MemoryPanel)
  const memTab = [...stage.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('群记忆'))
  await h.act(async () => { memTab.click() })
  await h.flush()
  assert.equal(stage.textContent.includes('M4'), false)
  assert.ok(stage.querySelector('.omx-mem-panel'))
  assert.ok(h.requests.some(r => r.path.startsWith('/omnimux/bots/memory?') && r.path.includes('roomId=room-1')))
  assert.match(stage.textContent, /群聊先对齐分镜再出图/)
  assert.equal(stage.textContent.includes('\u00b7'), false)

  // Switch back to 成员与设置 and delete group via ConfirmModal
  const settingsTab = [...stage.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('成员与设置'))
  await h.act(async () => { settingsTab.click() })
  await h.flush()
  const deleteGroupBtn = [...stage.querySelectorAll('.omx-room-drawer button')].find(b => b.textContent.trim() === '删除群聊')
  await h.act(async () => { deleteGroupBtn.click() })
  await h.flush()
  const confirmDialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.ok(confirmDialog)
  const confirmDeleteBtn = [...confirmDialog.querySelectorAll('button')].find(b => b.textContent.trim() === '删除群聊')
  await h.act(async () => { confirmDeleteBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/groups/room-1' && r.method === 'DELETE'))
  assert.equal(h.closedCount, 1)

  // Missing-room EmptyState guard renders when room is absent and closeRoom returns to chat
  await h.act(async () => {
    h.events.emit(BOTS_ROOM_EVENT, { payload: { type: 'room-deleted', roomId: 'room-1' } })
  })
  await h.flush()
  assert.match(stage.textContent, /群聊不可用/)
  const backBtn = [...stage.querySelectorAll('button')].find(b => b.textContent.trim() === '返回对话')
  await h.act(async () => { backBtn.click() })
  assert.equal(h.closedCount, 2)
})

test('GroupChatView resets sending and loadingEarlier cleanly across room switches while requests are pending', async t => {
  const twoRoomSnapshot = {
    revision: 1,
    bots: [
      { id: 'bot-main', name: '主编', role: 'Lead', color: 'green', sessionId: 's-main', workDir: '/projects/launch', segments: [], tasks: [] },
      { id: 'bot-visual', name: '视觉编辑', role: 'Visual', color: 'blue', sessionId: 's-visual', workDir: '/projects/launch', segments: [], tasks: [] },
    ],
    mainBotIds: ['bot-main'],
    sections: [],
    rooms: [
      { id: 'room-1', name: '群聊一', members: ['bot-main', 'bot-visual'], mode: 'everyone', seq: 1, tasks: {}, todos: [] },
      { id: 'room-2', name: '群聊二', members: ['bot-main', 'bot-visual'], mode: 'everyone', seq: 1, tasks: {}, todos: [] },
    ],
    roomRows: [
      { id: 'room-1', name: '群聊一', memberCount: 2, members: ['bot-main', 'bot-visual'], mode: 'everyone', seq: 1, activeSpeakers: [] },
      { id: 'room-2', name: '群聊二', memberCount: 2, members: ['bot-main', 'bot-visual'], mode: 'everyone', seq: 1, activeSpeakers: [] },
    ],
    privateArchives: [],
    prefs: {},
    ownedSessionIds: ['s-main', 's-visual'],
    blockedSessionIds: [],
    readOnly: false,
    tasks: [],
    works: [],
    pausedWorks: [],
    waiting: {},
    approvals: [],
  }

  let resolveRoom1Post
  let resolveRoom2Post
  let resolveRoom1Earlier
  const h = mountM3Harness(t, {
    initialSnapshot: twoRoomSnapshot,
    routeHandler: async ({ path, method }) => {
      if (path === '/omnimux/bots/groups/room-1/rows?limit=40' && method === 'GET') {
        return { json: { ok: true, result: { roomId: 'room-1', seq: 2, rows: [{ seq: 2, ts: 1700000010000, from: 'bot-main', fromName: '主编', text: 'R1-INIT', route: { kind: 'visible' } }], hasMore: true } } }
      }
      if (path === '/omnimux/bots/groups/room-2/rows?limit=40' && method === 'GET') {
        return { json: { ok: true, result: { roomId: 'room-2', seq: 2, rows: [{ seq: 2, ts: 1700000015000, from: 'bot-visual', fromName: '视觉编辑', text: 'R2-INIT', route: { kind: 'visible' } }], hasMore: true } } }
      }
      if (path === '/omnimux/bots/groups/room-1/rows?beforeSeq=2&limit=40' && method === 'GET') {
        return new Promise(resolve => { resolveRoom1Earlier = resolve })
      }
      if (path === '/omnimux/bots/groups/room-2/rows?beforeSeq=2&limit=40' && method === 'GET') {
        return { json: { ok: true, result: { roomId: 'room-2', seq: 1, rows: [{ seq: 1, ts: 1700000005000, from: 'bot-main', fromName: '主编', text: 'R2-OLDER', route: { kind: 'visible' } }], hasMore: false } } }
      }
      if (path === '/omnimux/bots/groups/room-1/post' && method === 'POST') {
        return new Promise(resolve => { resolveRoom1Post = resolve })
      }
      if (path === '/omnimux/bots/groups/room-2/post' && method === 'POST') {
        return new Promise(resolve => { resolveRoom2Post = resolve })
      }
      return undefined
    },
  })

  await h.client.refresh()
  h.client.setActiveRoomId('room-1')

  function StageApp() {
    const snap = h.React.useSyncExternalStore(h.client.subscribe, h.client.getSnapshot)
    return h.React.createElement(h.ui.GroupChatView, {
      t: h.translate,
      useBots: sel => sel(snap),
      hooks: { bots: h.client, panelInfo: h.panelBridge },
      botsClient: h.client,
      readCatalogs: h.client.readCatalogs,
      closeRoom: h.closeRoom,
    })
  }

  await h.act(async () => { h.root.render(h.React.createElement(StageApp)) })
  await h.flush()

  const stage = h.container.querySelector('.omx-room-stage')
  assert.match(stage.textContent, /R1-INIT/)

  // Start loadEarlier in room-1 (held pending) and start send in room-1 (held pending)
  const earlierBtn1 = [...stage.querySelectorAll('button')].find(b => b.textContent.trim() === '加载更早消息')
  assert.ok(earlierBtn1)
  await h.act(async () => { earlierBtn1.click() })
  assert.equal(typeof resolveRoom1Earlier, 'function')

  const textarea1 = stage.querySelector('textarea.omx-room-textarea')
  await h.act(async () => { h.setValue(textarea1, '群一在途消息') })
  const sendBtn1 = [...stage.querySelectorAll('button')].find(b => b.textContent.trim() === '发送')
  await h.act(async () => { sendBtn1.click() })
  assert.equal(typeof resolveRoom1Post, 'function')
  assert.equal(sendBtn1.disabled, true)

  // Switch to room-2 while both room-1 requests are still pending
  await h.act(async () => { h.client.setActiveRoomId('room-2') })
  await h.flush()
  assert.match(stage.textContent, /R2-INIT/)

  // room-2 Send button MUST be enabled and immediately sendable
  const textarea2 = stage.querySelector('textarea.omx-room-textarea')
  await h.act(async () => { h.setValue(textarea2, '群二立即发送') })
  const sendBtn2 = [...stage.querySelectorAll('button')].find(b => b.textContent.trim() === '发送')
  assert.equal(sendBtn2.disabled, false, 'Send button in room-2 must be enabled immediately after switching rooms mid-send')

  // Start sending in room-2, then resolve room-1's stale post; room-2 MUST remain locked/sending until its own post resolves
  await h.act(async () => { sendBtn2.click() })
  assert.equal(typeof resolveRoom2Post, 'function')
  assert.equal(sendBtn2.disabled, true)

  await h.act(async () => {
    resolveRoom1Post({ json: { ok: true, result: { row: { seq: 3, ts: 1700000020000, from: 'user', fromName: 'User', text: '群一在途消息', route: { kind: 'visible' } } } } })
    resolveRoom1Earlier({ json: { ok: true, result: { roomId: 'room-1', seq: 1, rows: [{ seq: 1, ts: 1700000001000, from: 'bot-main', fromName: '主编', text: 'R1-OLDER', route: { kind: 'visible' } }], hasMore: false } } })
  })
  await h.flush()
  assert.equal(stage.textContent.includes('群一在途消息'), false, 'stale room-1 row must not leak into room-2')
  assert.equal(stage.textContent.includes('R1-OLDER'), false, 'stale room-1 earlier row must not leak into room-2')
  assert.equal(sendBtn2.disabled, true, 'settling stale room-1 send must not unlock active room-2 send')

  // Resolving room-2's own send unlocks room-2 and renders its row
  await h.act(async () => {
    resolveRoom2Post({ json: { ok: true, result: { row: { seq: 3, ts: 1700000025000, from: 'user', fromName: 'User', text: '群二立即发送', route: { kind: 'visible' } } } } })
  })
  await h.flush()
  assert.match(stage.textContent, /群二立即发送/)

  // room-2's load earlier button works cleanly too
  const earlierBtn2 = [...stage.querySelectorAll('button')].find(b => b.textContent.trim() === '加载更早消息')
  assert.ok(earlierBtn2)
  await h.act(async () => { earlierBtn2.click() })
  await h.flush()
  assert.match(stage.textContent, /R2-OLDER/)
})

test('group send recovery keeps new typing through unmount and reuses only the failed operation ID', async t => {
  let settleFirst
  const original = '发出的旧草稿'
  const latest = '后来输入的新草稿'
  const groupPath = '/omnimux/bots/groups/room-1/post'
  const h = mountM3Harness(t, {
    routeHandler: async ({ path, method, body }) => {
      if (method !== 'POST' || path !== groupPath) return undefined
      if (!settleFirst) return new Promise(resolve => { settleFirst = resolve })
      return { json: { ok: true, result: { row: { seq: 5, from: 'user', text: body.text, route: { kind: 'visible' } } } } }
    },
  })
  const mount = () => h.root.render(h.React.createElement(h.ui.GroupChatView, { t: h.translate, botsClient: h.client }))
  await h.act(async () => {
    await h.client.refresh()
    h.client.setActiveRoomId('room-1')
    mount()
  })
  await h.flush()
  const field = () => h.container.querySelector('textarea.omx-room-textarea')
  const button = label => [...h.container.querySelectorAll('button')].find(item => item.textContent.trim() === label)
  const send = () => button('发送').click()
  await h.act(async () => {
    h.setValue(field(), original)
  })
  await h.act(async () => { send() })
  assert.equal(field().value, '')
  await h.act(async () => { h.setValue(field(), latest) })

  await h.act(async () => {
    settleFirst({ status: 503, json: { ok: false, code: 'unknown-delivery' } })
  })
  await h.flush()
  assert.equal(field().value, latest, 'lost acknowledgement must preserve newly typed draft')
  await h.act(async () => { h.root.render(null) })
  await h.act(async () => { mount() })
  await h.flush()
  assert.equal(field().value, latest, 'same-tab remount must preserve unsent draft')
  assert.ok(button('重试发送'), 'same-tab remount must retain failed message action')
  await h.act(async () => { button('重试发送').click() })
  await h.flush()
  assert.equal(field().value, latest, 'retry must leave newer text untouched')
  assert.equal(button('重试发送'), undefined)
  assert.equal([...h.container.querySelectorAll('.omx-room-msg')].filter(row => row.textContent.includes(original)).length, 1)

  await h.act(async () => { h.setValue(field(), original) })
  await h.act(async () => { send() })
  await h.flush()
  const posts = h.requests.filter(request => request.path === groupPath)
  assert.equal(posts.length, 3)
  assert.deepEqual(posts.map(post => post.body.text), [original, original, original])
  assert.match(posts[0].body.requestId, /^[a-f0-9-]{36}$/)
  assert.equal(posts[1].body.requestId, posts[0].body.requestId)
  assert.notEqual(posts[2].body.requestId, posts[0].body.requestId)
})

test('group relay failure and uncertain member work offer distinct scoped recovery actions', async t => {
  const relayPath = '/omnimux/bots/groups/room-1/relay-retry'
  const h = mountM3Harness(t, {
    initialSnapshot: {
      bots: [], ownedSessionIds: [], blockedSessionIds: [],
      rooms: [{ id: 'room-1', name: '宣发讨论群', members: [], mode: 'everyone' }],
      relayFailures: [
        { id: 'relay-other', roomId: 'room-2', code: 'unavailable' },
        { id: 'relay-one', roomId: 'room-1', code: 'unavailable' },
        { id: 'relay-two', roomId: 'room-1', code: 'unknown-delivery' },
      ],
      pausedWorks: [{ id: 'w-one', ref: 'W1', roomId: 'room-1', reason: 'room_delivery_unknown' }],
    },
    routeHandler: async ({ path, method, body, snapshot }) => {
      if (method === 'POST' && path === relayPath) {
        return {
          snapshot: { ...snapshot, relayFailures: snapshot.relayFailures.filter(failure => failure.id !== body.id) },
          json: { ok: true, result: { ok: true } },
        }
      }
      return undefined
    },
  })
  await h.act(async () => {
    await h.client.refresh()
    h.client.setActiveRoomId('room-1')
    h.root.render(h.React.createElement(h.ui.GroupChatView, { t: h.translate, botsClient: h.client }))
  })
  await h.flush()
  const buttons = label => [...h.container.querySelectorAll('button')].filter(button => button.textContent.trim() === label)
  assert.equal(buttons('重试发送').length, 2)
  assert.equal(buttons('核对投递').length, 1)
  await h.act(async () => { buttons('重试发送')[0].click() })
  await h.flush()
  assert.equal(buttons('重试发送').length, 1)
  await h.act(async () => { buttons('重试发送')[0].click() })
  await h.flush()
  assert.deepEqual(h.requests.filter(request => request.path === relayPath).map(request => request.body),
    [{ id: 'relay-one' }, { id: 'relay-two' }])
  assert.equal(buttons('重试发送').length, 0)
  assert.equal(buttons('核对投递').length, 1)
  await h.act(async () => { buttons('核对投递')[0].click() })
  await h.flush()
  assert.equal(h.requests.find(request => request.path === '/omnimux/bots/works/w-one/resume').body.resumeChain, false)
})

test('room delivery verification card shows short references and keeps actions inside a 390px window', async t => {
  const workId = `room-invite:${'a'.repeat(64)}:bot-${'b'.repeat(32)}`
  const h = mountM3Harness(t, {
    viewportWidth: 390,
    initialSnapshot: {
      bots: [], ownedSessionIds: [], blockedSessionIds: [],
      rooms: [{ id: 'room-1', name: '宣发讨论群', members: [], mode: 'everyone' }],
      pausedWorks: [
        { id: workId, roomId: 'room-1', reason: 'room_delivery_unknown', toName: '视觉编辑' },
        { id: 'w-public', ref: 'W37', roomId: 'room-1', reason: 'idle_loop' },
      ],
    },
  })

  await h.act(async () => {
    await h.client.refresh()
    h.client.setActiveRoomId('room-1')
    h.root.render(h.React.createElement(h.ui.GroupChatView, { t: h.translate, botsClient: h.client }))
  })
  await h.flush()
  const [card, shortCard] = h.container.querySelectorAll('.omx-pause-card')
  const fit = runStyleDomProbe({
    name: 'group-work-recovery-width',
    styles: readFileSync(join(here, 'styles.css'), 'utf8'),
    html: `<div style="width:390px">${card.outerHTML}</div>`,
    measure: () => {
      const card = document.querySelector('.omx-pause-card')
      const bounds = card.getBoundingClientRect()
      return {
        width: bounds.width,
        internalOverflow: card.scrollWidth > card.clientWidth,
        actionsInside: [...card.querySelectorAll('button')].every(button => {
          const rect = button.getBoundingClientRect()
          return rect.width > 0 && rect.left >= bounds.left && rect.right <= bounds.right
        }),
      }
    },
  })
  assert.deepEqual(fit, { width: 390, internalOverflow: false, actionsInside: true })
  assert.doesNotMatch(card.textContent, /room-invite:/)
  assert.match(shortCard.textContent, /#W37/)
  assert.match(card.textContent, /视觉编辑/)
  assert.match(card.textContent, /群消息投递待核验/)
  const [check, cancel] = card.querySelectorAll('button')
  assert.equal(check.textContent.trim(), '核对投递')
  assert.equal(cancel.textContent.trim(), '取消工单')
  await h.act(async () => { check.click() })
  await h.flush()
  const review = h.requests.find(request => request.path === `/omnimux/bots/works/${encodeURIComponent(workId)}/resume`)
  assert.equal(review?.body.resumeChain, false)
})

test('GroupChatView preserves live room-row events emitted while initial readRoomRows is in flight', async t => {
  let resolveInitialRows
  const h = mountM3Harness(t, {
    routeHandler: async ({ path, method }) => {
      if (path === '/omnimux/bots/groups/room-1/rows?limit=40' && method === 'GET') {
        return new Promise(resolve => { resolveInitialRows = resolve })
      }
      return undefined
    },
  })

  await h.client.refresh()
  h.client.setActiveRoomId('room-1')

  function StageApp() {
    const snap = h.React.useSyncExternalStore(h.client.subscribe, h.client.getSnapshot)
    return h.React.createElement(h.ui.GroupChatView, {
      t: h.translate,
      useBots: sel => sel(snap),
      hooks: { bots: h.client, panelInfo: h.panelBridge },
      botsClient: h.client,
      readCatalogs: h.client.readCatalogs,
      closeRoom: h.closeRoom,
    })
  }

  await h.act(async () => { h.root.render(h.React.createElement(StageApp)) })
  await h.flush()
  assert.equal(typeof resolveInitialRows, 'function')

  // Emit live room-row while initial readRoomRows is still pending
  await h.act(async () => {
    h.events.emit(BOTS_ROOM_EVENT, {
      payload: {
        type: 'room-row',
        roomId: 'room-1',
        row: { seq: 5, ts: 1700000040000, from: 'bot-visual', fromName: '视觉编辑', text: '并发实时消息保留', route: { kind: 'visible' } },
      },
    })
  })
  const stage = h.container.querySelector('.omx-room-stage')
  assert.match(stage.textContent, /并发实时消息保留/)

  // Resolve initial readRoomRows with earlier page; live row MUST survive merge
  await h.act(async () => {
    resolveInitialRows({
      json: {
        ok: true,
        result: {
          roomId: 'room-1',
          seq: 4,
          rows: [
            { seq: 4, ts: 1700000030000, from: 'bot-main', fromName: '主编', text: '初始分页消息', route: { kind: 'visible' } },
          ],
          hasMore: false,
        },
      },
    })
  })
  await h.flush()

  assert.match(stage.textContent, /初始分页消息/)
  assert.match(stage.textContent, /并发实时消息保留/)
})

test('initial room history merges earlier rows with live arrivals made during the read', async () => {
  // For an initial room read with live rows delivered first, all unique room rows should remain visible in message order.
  const liveSequence = fc.shuffledSubarray([5, 6, 7], { minLength: 1 })
  await fc.assert(fc.asyncProperty(liveSequence, async delivered => {
    const initialRows = Promise.withResolvers()
    const h = mountM3Harness(undefined, {
      routeHandler: async ({ path, method }) => (
        path === '/omnimux/bots/groups/room-1/rows?limit=40' && method === 'GET' ? initialRows.promise : undefined
      ),
    })
    try {
      await h.client.refresh()
      h.client.setActiveRoomId('room-1')
      function StageApp() {
        const snap = h.React.useSyncExternalStore(h.client.subscribe, h.client.getSnapshot)
        return h.React.createElement(h.ui.GroupChatView, {
          t: h.translate,
          useBots: select => select(snap),
          hooks: { bots: h.client, panelInfo: h.panelBridge },
          botsClient: h.client,
        })
      }
      await h.act(async () => { h.root.render(h.React.createElement(StageApp)) })
      await h.flush()
      const stage = h.container.querySelector('.omx-room-stage')
      const row = (seq, text) => ({
        seq, ts: 1700000030000 + seq, from: 'bot-main', fromName: '主编', text, route: { kind: 'visible' },
      })
      await h.act(async () => {
        for (const seq of delivered) {
          h.events.emit(BOTS_ROOM_EVENT, {
            payload: { type: 'room-row', roomId: 'room-1', row: row(seq, `LIVE ${seq} TEXT`) },
          })
        }
      })
      await h.act(async () => {
        initialRows.resolve({
          json: { ok: true, result: { roomId: 'room-1', seq: 4, rows: [row(4, 'HISTORY 4 TEXT')], hasMore: false } },
        })
      })
      await h.flush()
      const observed = stage.textContent.match(/(?:HISTORY|LIVE) [4-7] TEXT/g)
      assert.deepEqual(observed, ['HISTORY 4 TEXT', ...delivered.toSorted((a, b) => a - b).map(seq => `LIVE ${seq} TEXT`)])
    } finally {
      h.dispose()
    }
  }), { seed: 591, numRuns: 7, examples: [[[5]]] })
})

test('GroupChatView and GroupDrawer guard undefined goal.current without rendering NaN', async t => {
  const h = mountM3Harness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        { id: 'bot-main', name: '主编', role: 'Lead', color: 'green', sessionId: 's-main', workDir: '/projects/launch', segments: [], tasks: [] },
        { id: 'bot-visual', name: '视觉编辑', role: 'Visual', color: 'blue', sessionId: 's-visual', workDir: '/projects/launch', segments: [], tasks: [] },
      ],
      mainBotIds: ['bot-main'],
      sections: [],
      rooms: [
        {
          id: 'room-1',
          name: '无序号目标群',
          members: ['bot-main', 'bot-visual'],
          mode: 'everyone',
          seq: 0,
          tasks: {},
          todos: [],
          goal: {
            id: 'goal-undef',
            title: '阶段目标',
            status: 'drafting',
            current: undefined,
            stages: [
              { id: 's1', title: 'S1', status: 'pending', tasks: [] },
              { id: 's2', title: 'S2', status: 'pending', tasks: [] },
            ],
          },
        },
      ],
      roomRows: [
        { id: 'room-1', name: '无序号目标群', memberCount: 2, members: ['bot-main', 'bot-visual'], mode: 'everyone', seq: 0, activeSpeakers: [] },
      ],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-main', 's-visual'],
      blockedSessionIds: [],
      readOnly: false,
      tasks: [],
      works: [],
      pausedWorks: [],
      waiting: {},
      approvals: [],
    },
    ledgerPages: { initial: { roomId: 'room-1', seq: 0, rows: [], hasMore: false } },
  })

  await h.client.refresh()
  h.client.setActiveRoomId('room-1')

  function StageApp() {
    const snap = h.React.useSyncExternalStore(h.client.subscribe, h.client.getSnapshot)
    return h.React.createElement(h.ui.GroupChatView, {
      t: h.translate,
      useBots: sel => sel(snap),
      hooks: { bots: h.client, panelInfo: h.panelBridge },
      botsClient: h.client,
      readCatalogs: h.client.readCatalogs,
      closeRoom: h.closeRoom,
    })
  }

  await h.act(async () => { h.root.render(h.React.createElement(StageApp)) })
  await h.flush()

  const stage = h.container.querySelector('.omx-room-stage')
  assert.equal(stage.textContent.includes('NaN'), false, 'GroupChatView and GroupDrawer must not render NaN when goal.current is undefined')
  assert.match(stage.textContent, /1\/2/)
  assert.match(stage.textContent, /第 1\/2 阶段/)
})

test('GroupDrawer and GroupFormModal normalize room.permission "default" to permissionDefault label and GroupChatView CSS constrains 390px narrow layout', async t => {
  const defaultPermSnapshot = {
    revision: 1,
    bots: [
      { id: 'bot-main', name: '主编', role: 'Lead', color: 'green', sessionId: 's-main', workDir: '/projects/launch', segments: [], tasks: [] },
      { id: 'bot-visual', name: '视觉编辑', role: 'Visual', color: 'blue', sessionId: 's-visual', workDir: '/projects/launch', segments: [], tasks: [] },
    ],
    mainBotIds: ['bot-main'],
    sections: [],
    rooms: [
      {
        id: 'room-1',
        name: '窄屏权限测试群',
        members: ['bot-main', 'bot-visual'],
        admin: 'bot-main',
        mode: 'everyone',
        notice: '测试长公告不会在 390px 窄屏下被左侧窗体安全区缩进或横向溢出',
        permission: 'default',
        seq: 1,
        tasks: {},
        todos: [],
        goal: {
          id: 'goal-narrow',
          title: 'M3_VERY_LONG_GOAL_TITLE_FOR_390PX_ELLIPSIS',
          status: 'active',
          current: 0,
          stages: [{ id: 's1', title: 'S1', status: 'active', tasks: [] }],
        },
      },
    ],
    roomRows: [
      { id: 'room-1', name: '窄屏权限测试群', memberCount: 2, members: ['bot-main', 'bot-visual'], mode: 'everyone', seq: 1, activeSpeakers: [] },
    ],
    privateArchives: [],
    prefs: {},
    ownedSessionIds: ['s-main', 's-visual'],
    blockedSessionIds: [],
    readOnly: false,
    tasks: [],
    works: [],
    pausedWorks: [],
    waiting: {},
    approvals: [],
  }

  const h = mountM3Harness(t, {
    initialSnapshot: defaultPermSnapshot,
    viewportWidth: 390,
  })
  await h.client.refresh()
  h.client.setActiveRoomId('room-1')
  h.container.style.width = '338px'
  h.container.style.setProperty('--dsh-frame-leading-clearance', '160px')

  function NarrowApp() {
    const snap = h.React.useSyncExternalStore(h.client.subscribe, h.client.getSnapshot)
    return h.React.createElement(
      'div',
      { style: { width: '338px', '--dsh-frame-leading-clearance': '160px' } },
      h.React.createElement(h.ui.GroupChatView, {
        t: h.translate,
        useBots: sel => sel(snap),
        hooks: { bots: h.client, panelInfo: h.panelBridge },
        botsClient: h.client,
        readCatalogs: h.client.readCatalogs,
        closeRoom: h.closeRoom,
      }),
    )
  }

  await h.act(async () => { h.root.render(h.React.createElement(NarrowApp)) })
  await h.flush()

  // Open GroupDrawer at 390px and verify permission preset displays localized "跟随默认权限", never raw "default"
  const openDrawerBtn = h.container.querySelector('button[aria-label="展开群聊详情"]')
  assert.ok(openDrawerBtn)
  await h.act(async () => { openDrawerBtn.click() })
  await h.flush()

  const drawerSheet = h.dom.window.document.querySelector('.omx-room-drawer-sheet')
  assert.ok(drawerSheet)
  const permDropdown = drawerSheet.querySelector('[aria-label="权限预设"]')
  assert.ok(permDropdown)
  assert.match(permDropdown.textContent, /跟随默认权限/)
  assert.equal(/\bdefault\b/i.test(permDropdown.textContent), false)

  // Re-select Follow default in PermissionPicker -> auto-saves PATCH with permission: null (bottom Save button removed in Wave 2)
  assert.equal([...drawerSheet.querySelectorAll('button')].find(b => b.textContent.trim() === '保存'), undefined)
  await h.act(async () => { permDropdown.click() })
  await h.flush()
  const followDefaultItem = [...h.dom.window.document.querySelectorAll('.omx-perm-menu [role="menuitem"]')]
    .find(el => el.getAttribute('data-value') === '')
  assert.ok(followDefaultItem)
  await h.act(async () => { followDefaultItem.click() })
  await h.flush()
  const patchReq = h.requests.find(r => r.path === '/omnimux/bots/groups/room-1' && r.method === 'PATCH')
  assert.ok(patchReq)
  assert.equal(patchReq.body.permission, null)

  // GroupFormModal edit mode also normalizes room.permission === 'default'
  await h.act(async () => {
    h.root.render(h.React.createElement(h.ui.GroupFormModal, {
      open: true,
      mode: 'edit',
      room: defaultPermSnapshot.rooms[0],
      bots: defaultPermSnapshot.bots,
      sections: [],
      readCatalogs: h.client.readCatalogs,
      updateGroup: h.client.updateGroup,
      t: h.translate,
      onClose: () => {},
      onSaved: () => {},
    }))
  })
  await h.flush()
  const modalDialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.ok(modalDialog)
  const modalPerm = modalDialog.querySelector('[aria-label="权限预设"]')
  assert.ok(modalPerm)
  assert.match(modalPerm.textContent, /跟随默认权限/)
  assert.equal(/\bdefault\b/i.test(modalPerm.textContent), false)

  // Verify styles.css enforces minmax(0, 1fr), scopes --dsh-frame-leading-clearance to .omx-room-header-top, and allows .omx-room-goal-pill to shrink/truncate
  const stylesCss = readFileSync(join(here, 'styles.css'), 'utf8')
  const headerRule = /\.omx-room-header\s*\{([^}]+)\}/.exec(stylesCss)?.[1] ?? ''
  const headerTopRule = /\.omx-room-header-top\s*\{([^}]+)\}/.exec(stylesCss)?.[1] ?? ''
  const goalPillRule = /\.omx-room-header\s+\.omx-room-goal-pill\s*\{([^}]+)\}/.exec(stylesCss)?.[1] ?? ''
  assert.match(headerRule, /grid-template-columns:\s*minmax\(0,\s*1fr\)/)
  assert.equal(headerRule.includes('--dsh-frame-leading-clearance'), false, '--dsh-frame-leading-clearance must NOT indent .omx-room-header directly')
  assert.match(headerTopRule, /--dsh-frame-leading-clearance/)
  assert.match(goalPillRule, /flex:\s*0\s+1\s+auto/)
  assert.match(goalPillRule, /min-width:\s*0/)
  assert.match(goalPillRule, /max-width:\s*100%/)
  assert.match(goalPillRule, /overflow:\s*hidden/)
  assert.match(stylesCss, /\.omx-room-composer\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s)
  assert.match(stylesCss, /\.omx-room-msg\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s)
})

test('M4 GroupDrawer MemoryPanel handles group add/history-undo, 390px narrow drawer, readOnly, and memory errors', async t => {
  const h = mountM3Harness(t, { viewportWidth: 390 })
  await h.client.refresh()
  h.client.setActiveRoomId('room-1')

  function NarrowGroupApp() {
    const snap = h.React.useSyncExternalStore(h.client.subscribe, h.client.getSnapshot)
    return h.React.createElement(h.ui.GroupChatView, {
      t: h.translate,
      useBots: sel => sel(snap),
      hooks: { bots: h.client, panelInfo: h.panelBridge },
      botsClient: h.client,
      readCatalogs: h.client.readCatalogs,
      closeRoom: h.closeRoom,
    })
  }

  await h.act(async () => { h.root.render(h.React.createElement(NarrowGroupApp)) })
  await h.flush()

  const openDrawerBtn = h.container.querySelector('button[aria-label="展开群聊详情"]')
  await h.act(async () => { openDrawerBtn.click() })
  await h.flush()

  const drawerSheet = h.dom.window.document.querySelector('.omx-room-drawer-sheet')
  assert.ok(drawerSheet)

  const memTab = [...drawerSheet.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('群记忆'))
  await h.act(async () => { memTab.click() })
  await h.flush()
  assert.ok(drawerSheet.querySelector('.omx-mem-panel'))
  assert.match(drawerSheet.textContent, /群聊先对齐分镜再出图/)

  // Ask bar
  const askInput = drawerSheet.querySelector('.omx-mem-ask-input input')
  await h.act(async () => { h.setValue(askInput, '补充成片音轨要求') })
  const askSend = drawerSheet.querySelector('.omx-mem-ask-form button[type="submit"]')
  await h.act(async () => { askSend.click() })
  await h.flush()
  assert.match(drawerSheet.textContent, /已更新群聊协作记忆/)

  // Switch to Entries -> add entry in group scope
  const entriesTab = [...drawerSheet.querySelectorAll('.omx-mem-nav [role="tab"]')].find(el => el.textContent.includes('条目'))
  await h.act(async () => { entriesTab.click() })
  await h.flush()
  const addInput = drawerSheet.querySelector('.omx-mem-add-form input[placeholder="输入一条待保存的记忆…"]')
  await h.act(async () => { h.setValue(addInput, '群新增测试记忆') })
  const addBtn = drawerSheet.querySelector('.omx-mem-add-form button[type="submit"]')
  await h.act(async () => { addBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/memory/add' && r.body?.roomId === 'room-1' && r.body?.scope === 'group'))
  assert.match(drawerSheet.textContent, /群新增测试记忆/)

  // Switch to History -> 2-click undo
  const historyTab = [...drawerSheet.querySelectorAll('.omx-mem-nav [role="tab"]')].find(el => el.textContent.includes('变更'))
  await h.act(async () => { historyTab.click() })
  await h.flush()
  const undoBtn = [...drawerSheet.querySelectorAll('.omx-mem-history-row button')].find(b => b.textContent.trim() === '撤销')
  await h.act(async () => { undoBtn.click() })
  const confirmUndoBtn = [...drawerSheet.querySelectorAll('.omx-mem-history-row button')].find(b => b.textContent.trim() === '确认撤销')
  await h.act(async () => { confirmUndoBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/memory/restore' && r.body?.roomId === 'room-1'))
  assert.match(drawerSheet.textContent, /已撤销/)
  assert.equal(drawerSheet.textContent.includes('\u00b7'), false)

  // Verify styles.css enforces opaque background on .omx-mem-move-menu (guard:popover)
  const stylesCss = readFileSync(join(here, 'styles.css'), 'utf8')
  assert.match(stylesCss, /\.omx-mem-move-menu\s*\{[^}]*background:\s*var\(--dsw-alias-bg-layer-2,\s*var\(--dsw-alias-bg-base\)\)/s)
})

test('Wave 1: GroupChatView renders [PASS] and [Stopped] as quiet inline event rows without boxed cards or raw sentinel tokens', async t => {
  const h = mountM3Harness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        { id: 'bot-a', name: '策划编辑', color: 'blue', sessionId: 's-a', workDir: '/p' },
        { id: 'bot-b', name: '视觉导演', color: 'green', sessionId: 's-b', workDir: '/p' },
      ],
      rooms: [
        { id: 'room-1', name: '视觉对齐群', members: ['bot-a', 'bot-b'], mode: 'everyone' },
      ],
      roomRows: [
        { id: 'room-1', name: '视觉对齐群', memberCount: 2, members: ['bot-a', 'bot-b'], seq: 3, activeSpeakers: [] },
      ],
      approvals: [],
      pausedWorks: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-a', 's-b'],
      blockedSessionIds: [],
    },
    ledgerPages: {
      initial: {
        roomId: 'room-1',
        seq: 3,
        hasMore: false,
        rows: [
          { seq: 1, ts: 1700000001000, from: 'bot-a', fromName: '策划编辑', kind: 'passed', text: '[PASS]', route: { kind: 'visible' } },
          { seq: 2, ts: 1700000002000, from: 'bot-b', fromName: '视觉导演', kind: 'stopped', text: '[Stopped]', route: { kind: 'visible' } },
          { seq: 3, ts: 1700000003000, from: 'bot-a', fromName: '策划编辑', text: '正常发言内容', route: { kind: 'visible' } },
        ],
      },
    },
  })

  await h.client.refresh()
  h.client.setActiveRoomId('room-1')

  function StageApp() {
    const snap = h.React.useSyncExternalStore(h.client.subscribe, h.client.getSnapshot)
    return h.React.createElement(h.ui.GroupChatView, {
      t: h.translate,
      useBots: sel => sel(snap),
      hooks: { bots: h.client, panelInfo: h.panelBridge },
      botsClient: h.client,
      readCatalogs: h.client.readCatalogs,
      closeRoom: h.closeRoom,
    })
  }
  await h.act(async () => { h.root.render(h.React.createElement(StageApp)) })
  await h.flush()

  const stage = h.container.querySelector('.omx-room-stage')
  const passRow = stage.querySelector('li.omx-room-event[data-room-event="pass"]')
  const stoppedRow = stage.querySelector('li.omx-room-event[data-room-event="stopped"]')
  assert.ok(passRow)
  assert.ok(stoppedRow)
  assert.match(passRow.textContent, /策划编辑 已跳过本轮发言/)
  assert.match(stoppedRow.textContent, /视觉导演 已停止回复/)
  assert.equal(stage.textContent.includes('[PASS]'), false)
  assert.equal(stage.textContent.includes('[Stopped]'), false)
  assert.equal(stage.querySelectorAll('li.omx-room-msg').length, 1)
})

test('MentionInput adopts ComposerCard shell, card focus, Send/Sending/Stop state transitions, and drops redundant recipient label', async t => {
  let resolveSend
  let nextSnapshotPatch = null
  const h = mountM3Harness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        { id: 'bot-main', name: '主编', role: 'Lead', color: 'blue', sessionId: 's-main', workDir: '/p' },
        { id: 'bot-visual', name: '视觉导演', role: 'Visual', color: 'green', sessionId: 's-visual', workDir: '/p' },
      ],
      rooms: [
        { id: 'room-1', name: '社媒运营团队', members: ['bot-main', 'bot-visual'], mode: 'admin' },
      ],
      roomRows: [
        { id: 'room-1', name: '社媒运营团队', memberCount: 2, members: ['bot-main', 'bot-visual'], seq: 0, activeSpeakers: [] },
      ],
      approvals: [],
      pausedWorks: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-main', 's-visual'],
      blockedSessionIds: [],
      readOnly: false,
    },
    routeHandler: ({ method, path, snapshot }) => {
      if (method === 'GET' && path === '/omnimux/bots' && nextSnapshotPatch) {
        const merged = { ...snapshot, ...nextSnapshotPatch }
        nextSnapshotPatch = null
        return { snapshot: merged, json: { ok: true, snapshot: merged } }
      }
      if (method === 'POST' && path === '/omnimux/bots/groups/room-1/post') {
        return new Promise(resolve => { resolveSend = resolve })
      }
      return undefined
    },
  })

  await h.client.refresh()
  h.client.setActiveRoomId('room-1')

  function StageApp() {
    const snap = h.React.useSyncExternalStore(h.client.subscribe, h.client.getSnapshot)
    return h.React.createElement(h.ui.GroupChatView, {
      t: h.translate,
      useBots: sel => sel(snap),
      hooks: { bots: h.client, panelInfo: h.panelBridge },
      botsClient: h.client,
      readCatalogs: h.client.readCatalogs,
      closeRoom: h.closeRoom,
    })
  }
  await h.act(async () => { h.root.render(h.React.createElement(StageApp)) })
  await h.flush()

  const stage = h.container.querySelector('.omx-room-stage')
  const card = stage.querySelector('[data-dsh-ui-kit-composer-card]')
  assert.ok(card, 'Expected shared ComposerCard marker')
  assert.equal(stage.querySelector('[data-composer-card]'), null, 'Must not collide with host [data-composer-card]')
  assert.equal(stage.querySelector('.omx-room-recipient'), null, 'Redundant bottom recipient label must be removed')

  const textarea = stage.querySelector('textarea.omx-room-textarea')
  const actionButtons = [...stage.querySelectorAll('.omx-room-compose-actions button')]
  const mentionBtn = actionButtons[0]
  const primaryBtn = stage.querySelector('.omx-room-compose-actions [data-composer-action]')
  assert.ok(mentionBtn && mentionBtn.textContent.trim() === '@ 成员')
  assert.ok(primaryBtn && primaryBtn === actionButtons.at(-1))

  // Clicking empty card chrome delegates focus to textarea
  let focusCalls = 0
  textarea.focus = () => { focusCalls += 1 }
  await h.act(async () => {
    card.dispatchEvent(new h.dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  })
  assert.equal(focusCalls, 1)

  // 1. Idle + empty -> send disabled
  assert.equal(primaryBtn.getAttribute('data-composer-action'), 'send')
  assert.equal(primaryBtn.disabled, true)

  // 2. Typing -> send enabled
  await h.act(async () => { h.setValue(textarea, '先整理今日选题') })
  assert.equal(primaryBtn.getAttribute('data-composer-action'), 'send')
  assert.equal(primaryBtn.disabled, false)

  // 3. Sending -> spinner sending mode, disabled + busy
  await h.act(async () => { primaryBtn.click() })
  assert.equal(primaryBtn.getAttribute('data-composer-action'), 'sending')
  assert.equal(primaryBtn.getAttribute('data-sending'), 'true')
  assert.equal(primaryBtn.disabled, true)

  await h.act(async () => {
    resolveSend({ json: { ok: true, result: { row: { seq: 1, ts: 1700000001000, from: 'user', fromName: 'User', text: '先整理今日选题', route: { kind: 'visible' } } } } })
  })
  await h.flush()

  // 4. Running + empty draft -> Stop mode calling /stop
  nextSnapshotPatch = {
    revision: 2,
    roomRows: [{
      id: 'room-1',
      name: '社媒运营团队',
      memberCount: 2,
      members: ['bot-main', 'bot-visual'],
      seq: 1,
      activeSpeakers: [{ botId: 'bot-visual', startedAt: 1700000002000 }],
    }],
  }
  await h.act(async () => { await h.client.refresh() })
  await h.flush()
  assert.equal(primaryBtn.getAttribute('data-composer-action'), 'stop')
  assert.equal(primaryBtn.getAttribute('aria-label'), '全部停止')
  assert.equal(primaryBtn.disabled, false)
  assert.equal(
    [...stage.querySelectorAll('button')].filter(b => b.textContent.trim() === '全部停止').length,
    1,
    'header Stop all button text must remain unique inside .omx-room-stage when ComposerCard shows stop mode',
  )

  // 5. Typing while bots are active switches back to Send mode without clearing speaker state
  await h.act(async () => { h.setValue(textarea, '补充一条约束') })
  assert.equal(primaryBtn.getAttribute('data-composer-action'), 'send')
  assert.equal(primaryBtn.getAttribute('aria-label'), '发送')

  // Clearing back to empty while bots still speak switches back to Stop and triggers stopGroup on click
  await h.act(async () => { h.setValue(textarea, '') })
  assert.equal(primaryBtn.getAttribute('data-composer-action'), 'stop')
  await h.act(async () => { primaryBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/groups/room-1/stop' && r.body?.botId === undefined))

  // 6. readOnly disables all composer controls even while speakers active
  nextSnapshotPatch = { revision: 3, readOnly: true }
  await h.act(async () => { await h.client.refresh() })
  await h.flush()
  assert.equal(textarea.disabled, true)
  assert.equal(mentionBtn.disabled, true)
  assert.equal(primaryBtn.disabled, true)
})

test('real Chromium: ComposerCard layout, token surface, auto-grow reset, light/dark parity, and 390px narrow fit', async t => {
  const kitLib = readFileSync(join(here, '../../../../packages/dsh-ui-kit/lib/index.js'), 'utf8')
  const extractKitCss = name => {
    const match = kitLib.match(new RegExp(`injectCss\\("${name.replace(/\./g, '\\.')}",\\s*("(?:[^"\\\\]|\\\\.)*")\\)`))
    assert.ok(match, `Missing compiled CSS for ${name} in dsh-ui-kit/lib/index.js`)
    return JSON.parse(match[1])
  }
  const stylesCss = readFileSync(join(here, 'styles.css'), 'utf8')
  const composerCss = extractKitCss('ComposerCard.module.css')
  const buttonCss = extractKitCss('Button.module.css')

  const h = mountM3Harness(t, {
    routeHandler: ({ path, method }) => method === 'POST' && path.endsWith('/post')
      ? { status: 503, json: { ok: false, code: 'unknown-delivery' } }
      : undefined,
  })
  await h.act(async () => {
    await h.client.refresh()
    h.client.setActiveRoomId('room-1')
    h.root.render(h.React.createElement(h.ui.GroupChatView, { t: h.translate, botsClient: h.client }))
  })
  await h.act(async () => {
    h.client.setRoomDraft('room-1', '发送到群聊的原消息')
    await h.client.sendRoomDraft('room-1')
  })
  const stageMarkup = h.container.querySelector('.omx-room-composer-shell').outerHTML
  assert.match(stageMarkup, /发送到群聊的原消息/)

  const probeCss = `
    :where(.probe-reset, .probe-reset *) {
      box-sizing: content-box;
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --dsw-radius-panel: 28px;
      --dsw-radius-sm: 8px;
      --dsw-radius-xs: 6px;
      --dsw-elevation-stroke: 0 0 0 0.5px var(--dsw-elevation-stroke-color);
      --dsw-elevation-soft: var(--dsw-elevation-stroke), 0 4px 16px 0 rgba(0, 0, 0, 0.08);
      --dsw-elevation-prominent: var(--dsw-elevation-stroke), 0 8px 24px 0 rgba(0, 0, 0, 0.24);
      background: var(--dsw-alias-bg-base);
      color: var(--dsw-alias-label-primary);
    }
    body[data-theme="dark"] {
      --dsw-alias-bg-base: rgb(21, 21, 23);
      --dsw-alias-bg-layer-1: rgb(35, 35, 37);
      --dsw-alias-bg-layer-2: rgb(44, 44, 46);
      --dsw-specific-input-major: rgb(44, 44, 46);
      --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
      --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
      --dsw-alias-label-primary: rgb(249, 250, 251);
      --dsw-alias-label-secondary: rgb(198, 202, 209);
      --dsw-alias-label-tertiary: rgb(148, 154, 164);
      --dsw-alias-label-caption: rgb(129, 133, 140);
      --dsw-alias-label-on-color: rgb(255, 255, 255);
      --dsw-alias-brand-primary: rgb(249, 250, 251);
      --dsw-alias-button-info-fill: rgb(122, 170, 255);
      --dsw-alias-button-info-hover: rgb(65, 118, 230);
      --dsw-alias-state-business-primary: rgb(122, 170, 255);
      --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
      --dsw-alias-bg-multi-select: rgb(52, 54, 60);
    }
    body[data-theme="light"] {
      --dsw-alias-bg-base: rgb(255, 255, 255);
      --dsw-alias-bg-layer-1: rgb(249, 250, 251);
      --dsw-alias-bg-layer-2: rgb(255, 255, 255);
      --dsw-specific-input-major: rgb(255, 255, 255);
      --dsw-alias-border-l1: rgba(0, 0, 0, 0.06);
      --dsw-alias-border-l2: rgba(0, 0, 0, 0.11);
      --dsw-alias-label-primary: rgb(15, 17, 21);
      --dsw-alias-label-secondary: rgb(74, 82, 94);
      --dsw-alias-label-tertiary: rgb(118, 125, 136);
      --dsw-alias-label-caption: rgb(154, 160, 168);
      --dsw-alias-label-on-color: rgb(255, 255, 255);
      --dsw-alias-brand-primary: rgb(15, 17, 21);
      --dsw-alias-button-info-fill: rgb(65, 118, 230);
      --dsw-alias-button-info-hover: rgb(122, 170, 255);
      --dsw-alias-state-business-primary: rgb(65, 118, 230);
      --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
      --dsw-alias-bg-multi-select: rgb(235, 241, 252);
    }
    .probe-stage[data-width="1440"] { width: 1440px; }
    .probe-stage[data-width="390"] { width: 390px; }
    ${composerCss}
    ${buttonCss}
    ${stylesCss}
  `

  const res = runStyleDomProbe({
    name: 'group-composer-unified',
    styles: probeCss,
    viewportHeight: 900,
    html: `
      <div class="probe-reset probe-stage" id="probe-stage" data-theme="dark" data-width="1440">
        <div class="omx-room-stage" style="height: 760px;">
          <div class="omx-room-main">
            <div class="omx-room-scroll">
              <ol class="omx-room-messages" id="probe-msgs">
                <li class="omx-room-msg"><div class="omx-room-msg-body">消息对齐基线</div></li>
              </ol>
            </div>
            ${stageMarkup}
          </div>
        </div>
      </div>
      <div id="probe-popover" class="omx-mention-popover" role="listbox" style="display: grid;">
        <div class="omx-mention-option" data-active="true">@策划编辑</div>
      </div>
    `,
    measure: () => {
      const stage = document.getElementById('probe-stage')
      const composer = stage.querySelector('.omx-room-composer')
      const card = stage.querySelector('[data-dsh-ui-kit-composer-card]')
      const ta = stage.querySelector('textarea.omx-room-textarea')
      const msgs = document.getElementById('probe-msgs')
      const primary = stage.querySelector('[data-composer-action]')
      const mentionBtn = stage.querySelector('.omx-room-mention-trigger')
      const popover = document.getElementById('probe-popover')
      const recovery = stage.querySelector('.omx-room-send-recovery')
      const retry = [...recovery.querySelectorAll('button')].at(-1)

      function syncHeight() {
        ta.style.height = 'auto'
        const sh = ta.scrollHeight
        ta.style.height = Math.max(36, Math.min(sh, 336)) + 'px'
        ta.style.overflowY = sh > 336 ? 'auto' : 'hidden'
      }

      const roomMain = stage.querySelector('.omx-room-main')
      const measureCase = (theme, widthAttr) => {
        document.body.dataset.theme = theme
        stage.dataset.theme = theme
        stage.dataset.width = widthAttr
        document.body.style.width = widthAttr + 'px'
        syncHeight()
        const cRect = card.getBoundingClientRect()
        const mRect = msgs.getBoundingClientRect()
        const tRect = ta.getBoundingClientRect()
        const bRect = primary.getBoundingClientRect()
        const lRect = mentionBtn.getBoundingClientRect()
        const rRect = recovery.getBoundingClientRect()
        const retryRect = retry.getBoundingClientRect()
        // Check hit testing before showing the @ picker in the same spot.
        popover.style.display = 'none'
        const retryClickable = retry.contains(document.elementFromPoint(
          retryRect.left + retryRect.width / 2,
          retryRect.top + retryRect.height / 2,
        ))
        recovery.style.display = 'none'
        const composerStaysPut = cRect.top === card.getBoundingClientRect().top
          && mRect.bottom === msgs.getBoundingClientRect().bottom
        recovery.style.display = ''
        popover.style.display = 'grid'

        // Position popover right above the card (matching computeMentionPopoverPos)
        const vw = Number(widthAttr)
        const popW = Math.min(320, Math.max(220, vw - 16))
        const popLeft = Math.max(8, Math.min(cRect.left, vw - popW - 8))
        popover.style.width = popW + 'px'
        popover.style.left = popLeft + 'px'
        const popH = popover.getBoundingClientRect().height || 44
        popover.style.top = Math.max(8, cRect.top - popH - 8) + 'px'
        const pRect = popover.getBoundingClientRect()

        const csComposer = getComputedStyle(composer)
        const csCard = getComputedStyle(card)
        const csTa = getComputedStyle(ta)
        const csPrimary = getComputedStyle(primary)
        const csPop = getComputedStyle(popover)

        return {
          composerBorderTop: csComposer.borderTopWidth,
          cardRadius: csCard.borderRadius,
          cardBg: csCard.backgroundColor,
          cardWidth: Math.round(cRect.width),
          msgsWidth: Math.round(mRect.width),
          cardRight: Math.round(cRect.right),
          msgsRight: Math.round(mRect.right),
          primaryWidth: Math.round(bRect.width),
          primaryHeight: Math.round(bRect.height),
          primaryRadius: parseFloat(csPrimary.borderRadius),
          primaryRight: Math.round(bRect.right),
          mentionLeft: Math.round(lRect.left),
          taBorderTop: csTa.borderTopWidth,
          taBg: csTa.backgroundColor,
          taResize: csTa.resize,
          taSingleHeight: Math.round(tRect.height),
          popBg: csPop.backgroundColor,
          popLeft: Math.round(pRect.left),
          popRight: Math.round(pRect.right),
          popBottom: Math.round(pRect.bottom),
          recoveryLeft: Math.round(rRect.left),
          recoveryRight: Math.round(rRect.right),
          recoveryBottom: Math.round(rRect.bottom),
          composerStaysPut,
          retryClickable,
          cardTop: Math.round(cRect.top),
          overflowX: (
            stage.scrollWidth > vw
            || roomMain.scrollWidth > vw
            || composer.scrollWidth > vw
            || Math.round(cRect.right) > vw
            || Math.round(mRect.right) > vw
          ),
        }
      }

      const darkWide = measureCase('dark', '1440')
      const lightWide = measureCase('light', '1440')
      const darkNarrow = measureCase('dark', '390')

      // Multiline auto-grow + reset check in dark 1440
      document.body.dataset.theme = 'dark'
      stage.dataset.theme = 'dark'
      stage.dataset.width = '1440'
      document.body.style.width = '1440px'
      ta.value = '第1行\n第2行\n第3行\n第4行\n第5行'
      syncHeight()
      const multilineHeight = Math.round(ta.getBoundingClientRect().height)
      ta.value = ''
      syncHeight()
      const resetHeight = Math.round(ta.getBoundingClientRect().height)

      return { darkWide, lightWide, darkNarrow, multilineHeight, resetHeight }
    },
  })

  for (const [label, m] of [
    ['darkWide', res.darkWide],
    ['lightWide', res.lightWide],
    ['darkNarrow', res.darkNarrow],
  ]) {
    assert.equal(m.composerBorderTop, '0px', `${label}: composer top divider must be removed`)
    assert.equal(m.cardRadius, '28px', `${label}: floating card must keep 28px radius`)
    assert.notEqual(m.cardBg, 'rgba(0, 0, 0, 0)', `${label}: card surface must be non-transparent`)
    assert.ok(Math.abs(m.cardWidth - m.msgsWidth) <= 1, `${label}: message column width (${m.msgsWidth}) must match card width (${m.cardWidth})`)
    assert.equal(m.primaryWidth, 32, `${label}: primary button width must be 32px`)
    assert.equal(m.primaryHeight, 32, `${label}: primary button height must be 32px`)
    assert.ok(m.primaryRadius >= 16, `${label}: primary button must stay circular`)
    assert.equal(m.taBorderTop, '0px', `${label}: textarea must be borderless`)
    assert.equal(m.taBg, 'rgba(0, 0, 0, 0)', `${label}: textarea background must be transparent`)
    assert.equal(m.taResize, 'none', `${label}: textarea resize handle must be disabled`)
    assert.ok(m.taSingleHeight >= 36 && m.taSingleHeight < 60, `${label}: single-line floor out of range (${m.taSingleHeight}px)`)
    assert.notEqual(m.popBg, 'rgba(0, 0, 0, 0)', `${label}: popover background must stay opaque`)
    assert.ok(m.popBottom <= m.cardTop, `${label}: popover (${m.popBottom}) must sit cleanly above card (${m.cardTop})`)
    assert.ok(m.recoveryLeft >= 0 && m.recoveryRight <= m.cardRight && m.recoveryBottom < m.cardTop, `${label}: recovery spans ${m.recoveryLeft}–${m.recoveryRight} with bottom ${m.recoveryBottom}; composer right ${m.cardRight}, top ${m.cardTop}`)
    assert.equal(m.composerStaysPut, true, `${label}: transient recovery does not move the composer`)
    assert.equal(m.retryClickable, true, `${label}: retry button receives pointer hits`)
  }

  assert.ok(res.darkWide.cardWidth <= 912, 'desktop composer card max-width must stay <= 912px')
  assert.notEqual(res.darkWide.cardBg, res.lightWide.cardBg, 'dark and light composer surfaces must react to theme tokens')
  assert.equal(res.darkNarrow.overflowX, false, '390px narrow viewport must not overflow horizontally')
  assert.ok(res.darkNarrow.popLeft >= 0 && res.darkNarrow.popRight <= 390, '390px popover must remain inside viewport')
  assert.ok(res.darkNarrow.mentionLeft >= 0 && res.darkNarrow.primaryRight <= 390, '390px card buttons must stay inside viewport')
  assert.ok(res.multilineHeight > res.darkWide.taSingleHeight + 40, 'multiline draft must auto-grow textarea height')
  assert.equal(res.resetHeight, res.darkWide.taSingleHeight, 'clearing draft must reset textarea back to single-line height')
})

function openRelay(sessionId) {
  const session = { getSnapshot: () => ({ openState: 'open' }), subscribe: () => () => {} }
  return { sessionId, ready: Promise.resolve({ session }), release() {} }
}

test('GroupChatView checks the relay state after ready and ignores a stale opening after a room switch', async t => {
  const rooms = ['one', 'two'].map(id => ({ id, sessionId: 'relay-' + id, name: id, members: [], mode: 'everyone' }))
  const h = mountM3Harness(t, {
    initialSnapshot: { revision: 1, rooms, bots: [], ownedSessionIds: [], blockedSessionIds: [] },
  })
  const { React, ui } = h
  const attempts = []
  const sessions = {
    retain(sessionId) {
      const listeners = new Set()
      const opening = Promise.withResolvers()
      let openState = 'loading'
      const session = {
        getSnapshot: () => ({ openState }),
        subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) },
      }
      const attempt = {
        sessionId, listeners, released: false,
        publish(state) {
          openState = state
          for (const listener of [...listeners]) listener()
        },
        settle(state) {
          this.publish(state)
          opening.resolve({ session })
        },
        reject: () => opening.reject(new Error('opening cancelled')),
      }
      attempts.push(attempt)
      return { sessionId, ready: opening.promise, release() { attempt.released = true } }
    },
  }
  const retry = () => h.container.querySelector('.omx-room-composer-connecting button')
  const editor = () => h.container.querySelector('[data-relay-editor]')
  await h.client.refresh()
  h.client.setActiveRoomId('one')
  await h.act(async () => {
    h.root.render(React.createElement(ui.GroupChatView, {
      t: h.translate, botsClient: h.client, readCatalogs: h.client.readCatalogs, closeRoom: h.closeRoom,
      SessionProvider: ({ children }) => children, sessions,
      renderSlot: () => React.createElement('textarea', { 'data-relay-editor': 'true' }),
    }))
  })
  await h.act(async () => { attempts[0].settle('error') })
  assert.ok(retry(), 'a resolved opening with openState=error still needs a retry')
  assert.equal(editor(), null)
  await h.act(async () => { retry().click() })
  assert.ok(attempts[0].released)
  assert.equal(attempts[0].listeners.size, 0)
  await h.act(async () => { attempts[1].reject() })
  assert.ok(retry(), 'a rejected readiness must also be recoverable')
  await h.act(async () => { retry().click() })
  await h.act(async () => { attempts[2].settle('open') })
  assert.ok(editor())
  await h.act(async () => { attempts[2].publish('error') })
  assert.ok(retry(), 'a later failure of the event stream must be visible')
  await h.act(async () => { attempts[2].publish('open') })
  assert.ok(editor(), 'a recovered stream should reconnect without an extra retain')
  assert.equal(attempts.length, 3)
  await h.act(async () => { attempts[2].publish('error') })
  await h.act(async () => { retry().click() })
  await h.act(async () => { h.client.setActiveRoomId('two') })
  await h.act(async () => { attempts[4].settle('open') })
  const currentEditor = editor()
  assert.ok(currentEditor)
  await h.act(async () => { attempts[3].settle('error') })
  assert.equal(editor(), currentEditor)
  assert.equal(retry(), null)
  assert.equal(attempts[4].sessionId, 'relay-two')
  await h.act(async () => { h.root.render(null) })
  assert.ok(attempts.every(attempt => attempt.released && attempt.listeners.size === 0))
})

test('GroupChatView mounts native conversation host via SessionProvider, preserves composer stability across incoming rows, renders file chips, and cleans up workbench bridge', async t => {
  const wbCalls = []
  let activeEmbeddedId
  const prevWb = globalThis.window?.__omnimuxWorkbench
  const retainedRefs = []
  let ensuredCount = 0

  const h = mountM3Harness(t, {
    routeHandler: ({ path, method, snapshot }) => {
      if (path === '/omnimux/bots/groups/room-1/session' && method === 'POST') {
        ensuredCount += 1
        const r = snapshot.rooms.find(x => x.id === 'room-1')
        if (r) r.sessionId = 'bot-room-relay-native-1'
        return { json: { ok: true, result: { roomId: 'room-1', sessionId: 'bot-room-relay-native-1' } } }
      }
      return undefined
    },
  })

  h.dom.window.__omnimuxWorkbench = {
    setActiveEmbeddedSessionId(id, expected) {
      wbCalls.push([id, expected])
      if (id == null) {
        if (expected === undefined || activeEmbeddedId === expected) activeEmbeddedId = undefined
      } else {
        activeEmbeddedId = id
      }
    },
  }
  t.after(() => {
    if (prevWb !== undefined && h.dom.window) h.dom.window.__omnimuxWorkbench = prevWb
  })

  await h.client.refresh()
  const { React, ui } = h

  function SessionProvider({ session, children }) {
    return React.createElement('div', { 'data-session-provider': session?.sessionId ?? 'none' }, children)
  }

  let composerMountCount = 0
  let composerUnmountCount = 0
  function MockNativeInputBar({ label }) {
    React.useEffect(() => {
      composerMountCount += 1
      return () => { composerUnmountCount += 1 }
    }, [])
    return React.createElement('textarea', {
      'data-native-composer-input': 'true',
      'aria-label': label,
      defaultValue: 'typing draft before incoming row',
    })
  }

  function renderSlot(slotName) {
    if (slotName !== 'omnimux-bots.room.conversation') return null
    return React.createElement(ui.RoomConversationHost, {
      openWorkspace: () => {},
      renderFactorySlot(factoryName, _props, options) {
        assert.equal(factoryName, 'conversation.content')
        const ViewsComp = options?.slots?.views
        return React.createElement(
          'div',
          { 'data-native-conversation-content': 'true', 'data-conversation-scroll': '' },
          ViewsComp ? React.createElement(ViewsComp, {}) : null,
          React.createElement(MockNativeInputBar, { label: 'native-room-composer' }),
        )
      },
    })
  }

  const sessions = {
    retain(id, opts) {
      assert.equal(opts.source, 'omnimuxBotsRoom')
      assert.deepEqual(opts.facets, { conversation: true })
      const record = { ...openRelay(id), released: false, release() { record.released = true } }
      retainedRefs.push(record)
      return record
    },
  }

  h.client.setActiveRoomId('room-1')
  await h.act(async () => {
    h.root.render(React.createElement(ui.GroupChatView, {
      t: h.translate,
      botsClient: h.client,
      readCatalogs: h.client.readCatalogs,
      closeRoom: h.closeRoom,
      SessionProvider,
      renderSlot,
      sessions,
    }))
  })
  await h.flush()

  assert.equal(ensuredCount, 1)
  assert.equal(retainedRefs.length, 1)
  assert.equal(retainedRefs[0].sessionId, 'bot-room-relay-native-1')
  assert.equal(activeEmbeddedId, 'bot-room-relay-native-1')
  assert.equal(composerMountCount, 1)
  assert.equal(composerUnmountCount, 0)
  const composerEl = h.container.querySelector('[data-native-composer-input]')
  assert.ok(composerEl)
  composerEl.value = 'in-progress user text'

  // Incoming room-row with files must update transcript & render file chips WITHOUT remounting InputBar
  await h.act(async () => {
    h.events.emit(BOTS_ROOM_EVENT, {
      type: 'room-row',
      roomId: 'room-1',
      row: {
        seq: 4,
        ts: Date.now(),
        from: 'user',
        fromName: 'User',
        text: 'Check uploaded spec',
        files: [{ kind: 'image', name: 'hero-banner.png', mimeType: 'image/png', attachmentId: 'att-hero' }],
        route: { kind: 'invite', to: ['bot-visual'] },
      },
    })
  })
  await h.flush()

  assert.equal(composerMountCount, 1, 'Composer must not remount when new room rows arrive')
  assert.equal(composerUnmountCount, 0)
  assert.equal(h.container.querySelector('[data-native-composer-input]').value, 'in-progress user text')
  assert.match(h.container.textContent, /hero-banner\.png/)
  assert.ok(h.container.querySelector('.omx-room-msg-file-chip[data-kind="image"]'))

  // Unmount releases retained session reference and cleans up activeEmbeddedSessionId
  await h.act(async () => {
    h.root.render(null)
  })
  assert.equal(retainedRefs[0].released, true)
  assert.equal(activeEmbeddedId, undefined)
  assert.ok(wbCalls.some(([id, exp]) => id === undefined && exp === 'bot-room-relay-native-1'))
})

test('group native provider detaches the old reference before a group or controller switch releases it', async t => {
  const rooms = [
    { id: 'room-a', name: '当前群', sessionId: 'relay-a', members: [] },
    { id: 'room-b', name: '新群', sessionId: 'relay-b', members: [] },
  ]
  const h = mountM3Harness(t, {
    initialSnapshot: { rooms, bots: [], ownedSessionIds: [], blockedSessionIds: [] },
  })
  const { React, ui } = h
  const refs = []
  const attachedReferences = new Set()
  const releasedWhileAttached = []
  const staleRenders = []
  const expected = { controller: 'first' }

  function makeController(owner) {
    return {
      retain(id) {
        const reference = {
          ...openRelay(id),
          id,
          owner,
          released: false,
          readSessionId() {
            if (this.released) throw new Error('Session reference is released')
            return id
          },
          release() {
            if (attachedReferences.has(reference)) releasedWhileAttached.push(id)
            reference.released = true
          },
        }
        refs.push(reference)
        return reference
      },
    }
  }

  function SessionProvider({ session, children }) {
    const id = session.readSessionId()
    React.useLayoutEffect(() => {
      attachedReferences.add(session)
      return () => { attachedReferences.delete(session) }
    }, [session])
    const activeRoom = h.client.getActiveRoomId()
    if (id !== rooms.find(room => room.id === activeRoom)?.sessionId || session.owner !== expected.controller) {
      staleRenders.push({ activeRoom, id, owner: session.owner })
    }
    return React.createElement('div', { 'data-native-session': id }, children)
  }

  const renderSlot = () => React.createElement('span', {}, '原生输入')
  const first = makeController('first')
  const second = makeController('second')
  const render = sessions => h.root.render(React.createElement(ui.GroupChatView, {
    t: h.translate, botsClient: h.client, sessions, SessionProvider, renderSlot,
  }))

  await h.act(async () => {
    await h.client.refresh()
    h.client.setActiveRoomId('room-a')
    render(first)
  })
  assert.equal(h.container.querySelector('[data-native-session]').dataset.nativeSession, 'relay-a')

  await h.act(async () => { h.client.setActiveRoomId('room-b') })
  assert.equal(h.container.querySelector('[data-native-session]').dataset.nativeSession, 'relay-b')
  assert.equal(refs[0].released, true)
  assert.equal(refs[1].released, false)

  expected.controller = 'second'
  await h.act(async () => { render(second) })
  assert.equal(h.container.querySelector('[data-native-session]').dataset.nativeSession, 'relay-b')
  assert.equal(refs[1].released, true)
  assert.equal(refs[2].released, false)

  await h.act(async () => { render(undefined) })
  assert.equal(h.container.querySelector('[data-native-session]'), null)
  assert.equal(refs[2].released, true)
  assert.deepEqual(releasedWhileAttached, [], 'release must run after the old native provider has detached')
  assert.deepEqual(staleRenders, [], 'changing targets must not publish a provider with the prior reference')
})

test('GroupChatView connects the native composer when the recovered relay enters the session catalog', async t => {
  const firstRelay = 'room-relay-first'
  const secondRelay = 'room-relay-second'
  const residentRelay = 'room-relay-resident'
  const rooms = [
    { id: 'room-1', sessionId: firstRelay, name: '群聊一', members: [], mode: 'everyone' },
    { id: 'room-2', sessionId: secondRelay, name: '群聊二', members: [], mode: 'everyone' },
    { id: 'room-3', sessionId: residentRelay, name: '群聊三', members: [], mode: 'everyone' },
  ]
  const h = mountM3Harness(t, {
    initialSnapshot: { revision: 1, rooms, bots: [], ownedSessionIds: [], blockedSessionIds: [] },
  })
  const { React, ui } = h
  const subscribers = new Set()
  const retained = []
  const releases = []
  let failSecondRetain = true
  let refreshes = 0
  let snapshot = { ids: [], byId: {}, phase: 'pending', projectionsBySession: {} }

  function publishCatalog(ids, phase = 'ready') {
    snapshot = {
      ...snapshot,
      phase,
      ids,
      byId: Object.fromEntries(ids.map(id => [id, { id, retainedBy: {} }])),
    }
    for (const subscriber of [...subscribers]) subscriber()
  }

  const sessions = {
    async refresh() { refreshes++ },
    list: {
      getSnapshot: () => snapshot,
      subscribe(subscriber) {
        subscribers.add(subscriber)
        return () => subscribers.delete(subscriber)
      },
    },
    retain(id, options) {
      const catalogued = snapshot.ids.includes(id)
      if (!catalogued && id !== residentRelay) throw new Error(`sessions.retain: unknown session ${id}`)
      if (id === secondRelay && failSecondRetain) {
        failSecondRetain = false
        throw new Error('temporary relay acquisition failure')
      }
      retained.push({ id, signal: options.signal })
      // A successful retain synchronously publishes the new local retention count on the same list.
      if (catalogued) {
        const retainedRow = Object.fromEntries([[id, { id, retainedBy: { omnimuxBotsRoom: 1 } }]])
        snapshot = { ...snapshot, byId: { ...snapshot.byId, ...retainedRow } }
        for (const subscriber of [...subscribers]) subscriber()
      }
      return { ...openRelay(id), release: () => releases.push(id) }
    },
  }
  function SessionProvider({ session, children }) {
    return React.createElement('div', { 'data-session-provider': session.sessionId }, children)
  }
  function renderSlot(name) {
    assert.equal(name, 'omnimux-bots.room.conversation')
    return React.createElement('textarea', { 'data-native-composer-input': 'true' })
  }
  const composer = () => h.container.querySelector('[data-native-composer-input]')
  const currentSession = () => composer()?.closest('[data-session-provider]')?.getAttribute('data-session-provider')
  const connecting = () => h.container.querySelector('.omx-room-composer-connecting')
  const retry = () => connecting()?.querySelector('button')

  await h.client.refresh()
  h.client.setActiveRoomId('room-1')
  await h.act(async () => {
    h.root.render(React.createElement(ui.GroupChatView, {
      t: h.translate, botsClient: h.client, readCatalogs: h.client.readCatalogs, closeRoom: h.closeRoom,
      SessionProvider, renderSlot, sessions,
    }))
  })
  await h.flush()
  assert.ok(connecting())
  assert.equal(composer(), null)
  assert.deepEqual(retained, [])

  assert.ok(retry(), 'a completed refresh with a still-pending catalog must allow retry')
  assert.equal(refreshes, 1)
  await h.act(async () => { retry().click() })
  assert.equal(refreshes, 2, 'retry also refreshes a missing catalog row')
  await h.act(async () => { publishCatalog(['unrelated-session']) })
  assert.ok(connecting())
  assert.deepEqual(retained, [])
  const missingRelayRetry = retry()

  await h.act(async () => { publishCatalog(['unrelated-session', firstRelay]) })
  assert.ok(composer(), 'a later catalog update should mount the native composer for the existing room')
  assert.ok(missingRelayRetry, 'a ready catalog without the relay should offer retry')
  assert.equal(missingRelayRetry.disabled, false)
  assert.equal(currentSession(), firstRelay)
  assert.equal(connecting(), null)
  assert.deepEqual(retained.map(record => record.id), [firstRelay])

  const originalComposer = composer()
  await h.act(async () => { publishCatalog([firstRelay, 'another-session']) })
  assert.equal(composer(), originalComposer)
  assert.deepEqual(retained.map(record => record.id), [firstRelay])

  await h.act(async () => { h.client.setActiveRoomId('room-2') })
  assert.ok(connecting())
  assert.equal(composer(), null)
  assert.deepEqual(releases, [firstRelay])
  assert.ok(retained.at(0).signal.aborted)

  await h.act(async () => { publishCatalog([firstRelay, secondRelay]) })
  assert.ok(!failSecondRetain, 'attempts to connect when the second relay becomes available')
  assert.ok(connecting())
  assert.equal(composer(), null)
  assert.ok(retry(), 'a failed retain for a known relay should offer retry')
  assert.equal(retry().disabled, false)
  await h.act(async () => { retry().click() })
  assert.equal(currentSession(), secondRelay)
  assert.deepEqual(retained.map(record => record.id), [firstRelay, secondRelay])

  await h.act(async () => { h.client.setActiveRoomId('room-3') })
  assert.equal(currentSession(), residentRelay, 'the session service can retain a resident relay absent from the catalog')
  assert.deepEqual(retained.map(record => record.id), [firstRelay, secondRelay, residentRelay])
  assert.deepEqual(releases, [firstRelay, secondRelay])
  assert.ok(retained.at(1).signal.aborted)

  await h.act(async () => { h.root.render(null) })
  assert.deepEqual(releases, [firstRelay, secondRelay, residentRelay])
  assert.ok(retained.at(2).signal.aborted)
  assert.equal(subscribers.size, 0)
  assert.equal(refreshes, 3, 'listed and resident sessions need no extra list request')
})

test('Option A: RoomConversationHost embeds active view, user bubbles align right, Bot prose unboxes with copy & zero-echo parity', async t => {
  const customRows = [
    { seq: 1, ts: 1700000001000, from: 'user', fromName: 'User', text: '请整理本周投放清单' },
    {
      seq: 2,
      ts: 1700000002000,
      from: 'bot-main',
      fromName: '主编',
      text: '| 渠道 | 重点 |\n| --- | --- |\n| 小红书 | 种草测评 |',
      route: { kind: 'visible' },
    },
    {
      seq: 3,
      ts: 1700000003000,
      from: 'bot-visual',
      fromName: '视觉编辑',
      text: '收到，请 @主编 核对节奏',
      route: { kind: 'visible' },
    },
  ]
  const h = mountM3Harness(t, {
    routeHandler: ({ path, method, snapshot }) => {
      if (path === '/omnimux/bots/groups/room-1/session' && method === 'POST') {
        const r = snapshot.rooms.find(x => x.id === 'room-1')
        if (r) r.sessionId = 'bot-room-relay-native-a'
        return { json: { ok: true, result: { roomId: 'room-1', sessionId: 'bot-room-relay-native-a' } } }
      }
      if (path.startsWith('/omnimux/bots/groups/room-1/rows') && method === 'GET') {
        return { json: { ok: true, result: { rows: customRows, hasMore: false } } }
      }
      return undefined
    },
  })
  const { React, ui } = h
  const copiedValues = []
  h.dom.window.navigator.clipboard = {
    writeText: async value => {
      copiedValues.push(value)
    },
  }

  const factoryPropsObserved = []
  function SessionProvider({ children }) {
    return React.createElement('div', { 'data-mock-provider': 'true' }, children)
  }
  const sessions = {
    retain(id) {
      return openRelay(id)
    },
  }
  function renderSlot(slotName) {
    if (slotName !== 'omnimux-bots.room.conversation') return null
    return React.createElement(ui.RoomConversationHost, {
      renderFactorySlot(factoryName, props, options) {
        factoryPropsObserved.push({ factoryName, props })
        const ViewsComp = options?.slots?.views
        return React.createElement(
          'div',
          { 'data-embedded-root': props?.variant, 'data-conversation-scroll': '' },
          ViewsComp ? React.createElement(ViewsComp, {}) : null,
        )
      },
    })
  }

  await h.client.refresh()
  h.client.setActiveRoomId('room-1')
  await h.act(async () => {
    h.root.render(React.createElement(ui.GroupChatView, {
      t: h.translate,
      botsClient: h.client,
      readCatalogs: h.client.readCatalogs,
      closeRoom: h.closeRoom,
      SessionProvider,
      renderSlot,
      sessions,
    }))
  })
  await h.flush()

  // 1. Embedded host contract
  assert.equal(factoryPropsObserved.length > 0, true)
  const lastProps = factoryPropsObserved.at(-1)
  assert.equal(lastProps.factoryName, 'conversation.content')
  assert.equal(lastProps.props.variant, 'embedded')
  assert.equal(lastProps.props.phase, 'active')
  assert.equal(lastProps.props.hero, false)

  // 2. Right-aligned compact user bubble without boxed "我" header
  const userRow = h.container.querySelector('.omx-room-msg[data-role="user"]')
  assert.ok(userRow)
  assert.equal(userRow.querySelector('.omx-room-msg-head'), null)
  const userBubble = userRow.querySelector('.omx-room-user-bubble')
  assert.ok(userBubble)
  assert.match(userBubble.textContent, /请整理本周投放清单/)
  assert.ok(userRow.querySelector('.omx-room-msg-actions[data-align="end"]'))

  // 3. Unboxed Bot rows: admin badge, native Markdown table for plain reply, zero-echo mention preserved
  const botRows = [...h.container.querySelectorAll('.omx-room-msg[data-role="bot"]')]
  assert.equal(botRows.length, 2)
  assert.match(botRows[0].querySelector('.omx-room-msg-head').textContent, /主编/)
  assert.match(botRows[0].querySelector('.omx-room-msg-head').textContent, /管/)
  assert.ok(botRows[0].querySelector('table'), 'Plain bot Markdown table must render via native MarkdownText')
  const zeroEcho = botRows[1].querySelector('mark.omx-room-mention[data-zero-echo="true"]')
  assert.ok(zeroEcho, 'Bot reply containing @member mention must preserve zero-echo mark and tooltip')
  assert.match(zeroEcho.getAttribute('title') ?? '', /视觉提及/)

  // 4. Copy button copies raw Markdown text and toggles copied state without middle dots
  const copyBtn = botRows[0].querySelector('.omx-room-copy-btn')
  assert.ok(copyBtn)
  assert.equal(copyBtn.getAttribute('aria-label'), '复制')
  await h.act(async () => { copyBtn.click() })
  await h.flush()
  assert.deepEqual(copiedValues, ['| 渠道 | 重点 |\n| --- | --- |\n| 小红书 | 种草测评 |'])
  assert.equal(copyBtn.getAttribute('data-copied'), 'true')
  assert.equal(copyBtn.getAttribute('aria-label'), '已复制')
  assert.equal(h.container.textContent.includes('\u00b7'), false)
})

test('Option A: empty room stamps data-empty="true" on .omx-room-scroll-inner for vertical centering with docked composer', async t => {
  const h = mountM3Harness(t, {
    routeHandler: ({ path, method, snapshot }) => {
      if (path === '/omnimux/bots/groups/room-1/session' && method === 'POST') {
        const r = snapshot.rooms.find(x => x.id === 'room-1')
        if (r) r.sessionId = 'bot-room-relay-native-empty'
        return { json: { ok: true, result: { roomId: 'room-1', sessionId: 'bot-room-relay-native-empty' } } }
      }
      if (path.startsWith('/omnimux/bots/groups/room-1/rows') && method === 'GET') {
        return { json: { ok: true, result: { rows: [], hasMore: false } } }
      }
      return undefined
    },
  })
  const { React, ui } = h
  function SessionProvider({ children }) {
    return React.createElement('div', null, children)
  }
  const sessions = { retain: openRelay }
  function renderSlot(slotName) {
    if (slotName !== 'omnimux-bots.room.conversation') return null
    return React.createElement(ui.RoomConversationHost, {
      renderFactorySlot(_name, _props, options) {
        const ViewsComp = options?.slots?.views
        return React.createElement('div', { 'data-conversation-scroll': '' }, ViewsComp ? React.createElement(ViewsComp, {}) : null)
      },
    })
  }
  await h.client.refresh()
  h.client.setActiveRoomId('room-1')
  await h.act(async () => {
    h.root.render(React.createElement(ui.GroupChatView, {
      t: h.translate,
      botsClient: h.client,
      readCatalogs: h.client.readCatalogs,
      closeRoom: h.closeRoom,
      SessionProvider,
      renderSlot,
      sessions,
    }))
  })
  await h.flush()

  const inner = h.container.querySelector('.omx-room-scroll-inner')
  assert.ok(inner)
  assert.equal(inner.getAttribute('data-empty'), 'true')
  assert.ok(inner.querySelector('.omx-room-empty-state'))
})
