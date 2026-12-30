import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInThisContext } from 'node:vm'
import * as esbuild from 'esbuild'
import { JSDOM } from 'jsdom'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../..')
const require = createRequire(import.meta.url)

async function compileWave3Bundle() {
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
        export { createBotClient } from './store.js'
        export { BotTree } from './tree.jsx'
        export { BotInspector } from './inspector.jsx'
        export { TaskHeaderBar, TaskActionDock } from './TaskHeaderBar.jsx'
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

const BUNDLE_CODE = await compileWave3Bundle()

function mountWave3Ui(t, { initialSnapshot, selectedSessionId = 's-lead', permissionCatalog } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  })
  const prevGlobals = new Map()
  const setGlobal = (key, val) => {
    prevGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true })
  }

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
    rafTimers.delete(id)
    clearTimeout(id)
  }

  const globalKeys = [
    'window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent',
    'CustomEvent', 'getComputedStyle', 'DOMParser', 'MutationObserver', 'ResizeObserver',
    'requestAnimationFrame', 'cancelAnimationFrame',
  ]
  for (const key of globalKeys) {
    setGlobal(key, Reflect.get(dom.window, key))
  }
  setGlobal('IS_REACT_ACT_ENVIRONMENT', true)

  const mod = { exports: {} }
  const runner = runInThisContext(`(function(require, module, exports) {\n${BUNDLE_CODE}\n})`)
  runner(require, mod, mod.exports)
  const ui = mod.exports
  const React = require('react')
  const { act } = React
  const { createRoot } = require('react-dom/client')

  let root
  let client
  t.after(async () => {
    for (const id of rafTimers) clearTimeout(id)
    rafTimers.clear()
    if (root) {
      await act(async () => {
        root.unmount()
        await new Promise(r => setTimeout(r, 10))
      })
    }
    client?.dispose?.()
    dom.window.close()
    for (const [key, prev] of prevGlobals) {
      if (prev) Object.defineProperty(globalThis, key, prev)
      else Reflect.deleteProperty(globalThis, key)
    }
  })

  function createMiniStore(initial) {
    let state = initial
    const listeners = new Set()
    const store = selector => React.useSyncExternalStore(
      cb => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
      () => (selector ? selector(state) : state),
    )
    store.getSnapshot = () => state
    store.set = next => {
      state = next
      for (const cb of listeners) cb()
    }
    return store
  }

  const db = structuredClone(initialSnapshot)
  const requests = []
  const openedSessions = []
  const openedRooms = []
  const listeners = new Map()

  const events = {
    subscribe(channel, fn) {
      const set = listeners.get(channel) ?? new Set()
      listeners.set(channel, set)
      set.add(fn)
      return () => set.delete(fn)
    },
    emit(channel, payload) {
      for (const fn of listeners.get(channel) ?? []) fn(payload)
    },
  }

  const catalogs = permissionCatalog ?? {
    models: [],
    agentPresets: [],
    permissions: {
      defaultPreset: 'workspace-write',
      defaultPresetName: '工作区可写',
      options: [
        { value: 'read-only', name: '只读' },
        { value: 'workspace-write', name: '工作区可写' },
      ],
    },
  }

  const fetcher = async (path, options = {}) => {
    const method = options.method ?? 'GET'
    const body = options.body ? JSON.parse(options.body) : undefined
    requests.push({ path: String(path), method, body })

    if (String(path) === '/omnimux/bots' && method === 'GET') {
      return Response.json({ ok: true, snapshot: structuredClone(db) })
    }
    if (String(path).startsWith('/omnimux/bots/catalogs') && method === 'GET') {
      return Response.json({ ok: true, result: catalogs })
    }
    const sendMatch = /^\/omnimux\/bots\/tasks\/([^/]+)\/send$/.exec(String(path))
    if (sendMatch && method === 'POST') {
      const taskId = decodeURIComponent(sendMatch[1])
      return Response.json({ ok: true, result: { taskId, mode: body?.mode ?? 'steer' } })
    }
    const stopMatch = /^\/omnimux\/bots\/tasks\/([^/]+)\/stop$/.exec(String(path))
    if (stopMatch && method === 'POST') {
      const taskId = decodeURIComponent(stopMatch[1])
      for (const bot of db.bots ?? []) {
        for (const task of bot.tasks ?? []) {
          if (task.id === taskId) task.status = 'stopped'
        }
      }
      for (const task of db.tasks ?? []) {
        if (task.id === taskId) task.status = 'stopped'
      }
      events.emit('omnimux:bots-changed')
      return Response.json({ ok: true, result: { stopped: true, taskId } })
    }
    return Response.json({ ok: true, result: {} })
  }

  client = ui.createBotClient({ fetcher, events, readStorage: () => undefined })
  const tFn = (key, vars) => {
    let str = new Map(Object.entries(ui.zh)).get(key) ?? key
    if (vars) {
      for (const [k, v] of Object.entries(vars)) str = str.replaceAll(`{${k}}`, String(v))
    }
    return str
  }

  const botsHook = selector => React.useSyncExternalStore(
    client.subscribe,
    () => selector(client.getSnapshot()),
  )
  const sessionsStore = createMiniStore({
    ids: [selectedSessionId],
    byId: { [selectedSessionId]: { retainedBy: { mainView: 1 } } },
  })
  const sessionsHook = selector => sessionsStore(selector)
  const workspacesStore = createMiniStore({ items: [{ workspaceId: 'ws-1', title: 'OmniMux' }] })
  const statusStore = createMiniStore(new Map())
  const tabStore = createMiniStore({ tab: { navigation: { params: { sessionId: selectedSessionId } } } })
  const panelStore = createMiniStore({ activePanelId: null })
  const currentSessionRef = { current: selectedSessionId }

  const openSession = sid => {
    openedSessions.push(sid)
    currentSessionRef.current = sid
    sessionsStore.set({ ids: [sid], byId: { [sid]: { retainedBy: { mainView: 1 } } } })
    tabStore.set({ tab: { navigation: { params: { sessionId: sid } } } })
    renderApp()
  }
  const openRoom = roomId => {
    openedRooms.push(roomId)
  }

  const container = dom.window.document.getElementById('root')
  root = createRoot(container)

  const renderApp = () => {
    const sid = currentSessionRef.current
    root.render(React.createElement(
      'div',
      null,
      React.createElement('div', { 'data-testid': 'sidebar-root' }, React.createElement(ui.BotTree, {
        t: tFn,
        wide: true,
        expandSidebar() {},
        useBots: botsHook,
        usePanelInfo: panelStore,
        panelBridge: panelStore,
        botsClient: client,
        useSessions: sessionsHook,
        useWorkspaces: workspacesStore,
        useSessionStatus: statusStore,
        run: client.run,
        refresh: client.refresh,
        openSession,
        openRoom,
      })),
      React.createElement('div', { 'data-testid': 'header-root' }, React.createElement(ui.TaskHeaderBar, {
        t: tFn,
        sessionId: sid,
        useBots: botsHook,
        useSessionStatus: statusStore,
        botsClient: client,
        openSession,
      })),
      React.createElement('div', { 'data-testid': 'dock-root' }, React.createElement(ui.TaskActionDock, {
        t: tFn,
        sessionId: sid,
        useBots: botsHook,
        botsClient: client,
        openSession,
      })),
      React.createElement('div', { 'data-testid': 'inspector-root' }, React.createElement(ui.BotInspector, {
        t: tFn,
        useTabInfo: () => tabStore(),
        useBots: botsHook,
        useSessionStatus: statusStore,
        botsClient: client,
        openSession,
        run: client.run,
        readCatalogs: client.readCatalogs,
      })),
    ))
  }

  return {
    dom,
    container,
    client,
    requests,
    openedSessions,
    openSession,
    async mount() {
      await act(async () => {
        await client.refresh()
        await client.readCatalogs()
        renderApp()
      })
      await act(async () => { await Promise.resolve() })
    },
    act: fn => act(fn),
    async flush() {
      await act(async () => {
        await new Promise(r => setTimeout(r, 15))
      })
    },
    async waitFor(pred, { timeout = 800, message = 'waitFor timed out' } = {}) {
      const start = Date.now()
      while (Date.now() - start < timeout) {
        if (pred()) return
        await act(async () => { await new Promise(r => setTimeout(r, 15)) })
      }
      assert.fail(message)
    },
    setInput(el, value) {
      const prev = el.value
      const nativeSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')?.set
      if (nativeSetter) nativeSetter.call(el, value)
      else el.value = value
      if (el._valueTracker) el._valueTracker.setValue(prev === value ? `${value}__reset` : prev)
      el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    },
  }
}

test('Wave 3 UI E2E: Worker Dock pill, 150ms hover, interrupt send mode, background task header, default perm name, waiting popover, and sidebar search/fold', async t => {
  const now = Date.now() - 125_000
  const h = mountWave3Ui(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-lead',
          name: '主编',
          role: 'Lead',
          workspaceId: 'ws-1',
          sessionId: 's-lead',
          segments: [],
          tasks: [
            { id: 't-old-1', title: '归档草案', status: 'done', sessionId: 's-old-1', updatedAt: 100, segments: [], origin: 'task' },
            { id: 't-old-2', title: '历史复盘', status: 'stopped', sessionId: 's-old-2', updatedAt: 200, segments: [], origin: 'task' },
            { id: 't-old-3', title: '旧版校验', status: 'done', sessionId: 's-old-3', updatedAt: 300, segments: [], origin: 'task' },
            { id: 't-old-4', title: '竞品扫描', status: 'done', sessionId: 's-old-4', updatedAt: 400, segments: [], origin: 'task' },
            { id: 't-old-5', title: '摘要整理', status: 'failed', sessionId: 's-old-5', updatedAt: 500, segments: [], origin: 'task' },
            { id: 't-act-1', title: 'API 合规检查', status: 'running', sessionId: 's-act-1', workId: 'task:t-act-1', updatedAt: 600, segments: [], origin: 'task' },
          ],
        },
        { id: 'bot-dev', name: '研发', role: 'Dev', sectionId: 'sec-collapsed', workspaceId: 'ws-1', sessionId: 's-dev', segments: [], tasks: [] },
      ],
      mainBotIds: ['bot-lead'],
      sections: [
        { id: 'sec-collapsed', name: '折叠组', collapsed: true, order: 0 },
      ],
      rooms: [],
      privateArchives: [],
      ownedSessionIds: ['s-lead', 's-dev', 's-act-1', 's-old-1', 's-old-2', 's-old-3', 's-old-4', 's-old-5'],
      blockedSessionIds: [],
      approvals: [
        { id: 'app-1', botId: 'bot-lead', taskId: 't-act-1', taskTitle: 'API 合规检查', sessionId: 's-act-1', toolName: 'bash', reason: '运行全量迁移检查', at: now, answerable: true },
      ],
      pausedWorks: [],
      works: [
        { workId: 'task:t-act-1', kind: 'task', fromBotId: null, toBotId: 'bot-lead', sessionId: 's-act-1', status: 'running', rootWorkId: 'task:t-act-1' },
        { workId: 'w-1', ref: 'W-88', kind: 'delegate', fromBotId: 'bot-lead', toBotId: 'bot-dev', sessionId: 's-dev', status: 'waiting', rootWorkId: 'task:t-act-1' },
      ],
      recentStoppedWorks: [],
      waiting: {
        'bot-lead': {
          bots: ['bot-dev'],
          rooms: [],
          for: [],
          waits: [
            { id: 'w-1', kind: 'call', ref: 'W-88', to: 'bot-dev', name: '研发', sessionId: 's-dev', since: now },
            { id: 'approval:app-1', kind: 'approval', ref: 'W-88', title: '运行全量迁移检查', sessionId: 's-act-1', since: now },
          ],
        },
      },
      tasks: [
        { id: 't-old-1', botId: 'bot-lead', sessionId: 's-old-1', title: '归档草案', status: 'done', origin: 'task' },
        { id: 't-old-2', botId: 'bot-lead', sessionId: 's-old-2', title: '历史复盘', status: 'stopped', origin: 'task' },
        { id: 't-old-3', botId: 'bot-lead', sessionId: 's-old-3', title: '旧版校验', status: 'done', origin: 'task' },
        { id: 't-old-4', botId: 'bot-lead', sessionId: 's-old-4', title: '竞品扫描', status: 'done', origin: 'task' },
        { id: 't-old-5', botId: 'bot-lead', sessionId: 's-old-5', title: '摘要整理', status: 'failed', origin: 'task' },
        { id: 't-act-1', botId: 'bot-lead', sessionId: 's-act-1', title: 'API 合规检查', status: 'running', workId: 'task:t-act-1', origin: 'task' },
      ],
    },
  })
  await h.mount()

  const sidebarRoot = h.container.querySelector('[data-testid="sidebar-root"]')
  const headerRoot = h.container.querySelector('[data-testid="header-root"]')
  const dockRoot = h.container.querySelector('[data-testid="dock-root"]')
  const inspectorRoot = h.container.querySelector('[data-testid="inspector-root"]')

  // 1. W3-1 Worker Dock pill + separate count badges + inline approval card preserved + 150ms hover intent
  const pill = dockRoot.querySelector('.omx-worker-dock-pill')
  assert.ok(pill)
  assert.equal(pill.textContent.includes('·'), false)
  assert.match(dockRoot.querySelector('.omx-worker-dock-running')?.textContent ?? '', /2 个运行中/)
  assert.match(dockRoot.querySelector('.omx-worker-dock-approvals')?.textContent ?? '', /1 项待审批/)
  assert.ok(dockRoot.querySelector('.omx-approval-card'))

  await h.act(async () => {
    pill.dispatchEvent(new h.dom.window.MouseEvent('mouseover', { bubbles: true }))
  })
  await h.act(async () => { await new Promise(r => setTimeout(r, 40)) })
  assert.equal(h.dom.window.document.body.querySelector('.omx-worker-dock-popover'), null)

  await h.waitFor(
    () => Boolean(h.dom.window.document.body.querySelector('.omx-worker-dock-popover')),
    { message: 'Expected Worker Dock popover to open after 150ms hover intent' },
  )

  // Press Escape inside Worker Dock -> closes and restores focus to pill
  await h.act(async () => {
    h.dom.window.document.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await h.flush()
  assert.equal(h.dom.window.document.body.querySelector('.omx-worker-dock-popover'), null)
  assert.equal(h.dom.window.document.activeElement, pill)

  // Click opens immediately -> test B3 deduplication (only 1 task card + 1 distinct work card) & W3-2 interrupt mode
  await h.act(async () => { pill.click() })
  await h.flush()
  const dockPop = h.dom.window.document.body.querySelector('.omx-worker-dock-popover')
  assert.ok(dockPop)
  assert.equal(dockRoot.contains(dockPop), false)
  assert.equal(dockPop.querySelectorAll('.omx-task-card').length, 1)
  assert.equal(dockPop.querySelectorAll('.omx-work-card').length, 1)
  assert.ok(dockPop.textContent.includes('API 合规检查'))

  const steerBtn = [...dockPop.querySelectorAll('button')].find(b => b.textContent.trim() === '插话')
  assert.ok(steerBtn)
  await h.act(async () => { steerBtn.click() })
  await h.flush()

  const interruptChip = dockPop.querySelector('[data-omx-send-mode="interrupt"]')
  assert.ok(interruptChip)
  await h.act(async () => { interruptChip.click() })
  await h.flush()

  const followInput = dockPop.querySelector('input[placeholder="输入追问或纠偏指令"]')
  await h.act(async () => { h.setInput(followInput, '先跑单测') })
  const interruptSendBtn = [...dockPop.querySelectorAll('button')].find(b => b.textContent.trim() === '打断转向')
  assert.ok(interruptSendBtn)
  await h.act(async () => { interruptSendBtn.click() })
  await h.flush()

  const sendReq = h.requests.find(r => r.path === '/omnimux/bots/tasks/t-act-1/send' && r.method === 'POST')
  assert.equal(typeof sendReq?.body?.requestId, 'string')
  assert.deepEqual(sendReq?.body, {
    text: '先跑单测',
    steer: true,
    mode: 'interrupt',
    requestId: sendReq.body.requestId,
  })

  // Primary full-row jump from Worker Dock -> opens background task session -> W3-1 TaskHeaderBar shows badge + return button
  const jumpTaskBtn = dockPop.querySelector('[data-omx-worker-open="t-act-1"]')
  assert.ok(jumpTaskBtn)
  await h.act(async () => { jumpTaskBtn.click() })
  await h.flush()
  assert.equal(h.openedSessions.at(-1), 's-act-1')

  const bgBadge = headerRoot.querySelector('.omx-bg-task-badge')
  const returnBtn = headerRoot.querySelector('.omx-return-main-btn')
  assert.equal(bgBadge?.textContent?.trim(), '后台任务')
  assert.equal(returnBtn?.textContent?.trim(), '返回主对话')

  await h.act(async () => { returnBtn.click() })
  await h.flush()
  assert.equal(h.openedSessions.at(-1), 's-lead')

  // 2. W3-3 Inspector shows real default permission name & enriched wait rows
  const tasksTab = [...inspectorRoot.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('任务'))
  await h.act(async () => { tasksTab.click() })
  await h.flush()
  const inspectorWaits = inspectorRoot.querySelector('.omx-waiting-detail-list')
  assert.ok(inspectorWaits)
  assert.match(inspectorWaits.textContent, /#W-88/)
  assert.match(inspectorWaits.textContent, /待审批：运行全量迁移检查/)
  assert.match(inspectorWaits.textContent, /已等待 2 分钟/)

  const settingsTab = [...inspectorRoot.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('设置'))
  await h.act(async () => { settingsTab.click() })
  await h.waitFor(
    () => /跟随默认权限（工作区可写）/.test(inspectorRoot.querySelector('[aria-label="权限预设"]')?.textContent ?? ''),
    { message: 'Expected permission selector to show resolved default preset name' },
  )

  // 3. W3-3 Sidebar task folding (>3 terminal), keep-alive selection, waiting popover + Escape loop guard, and live search
  const historyToggle = sidebarRoot.querySelector('.omx-bot-history-toggle')
  assert.equal(historyToggle?.textContent?.trim(), '历史任务（2）')
  assert.equal(sidebarRoot.textContent.includes('归档草案'), false)
  assert.equal(sidebarRoot.textContent.includes('历史复盘'), false)
  assert.ok(sidebarRoot.textContent.includes('旧版校验'))

  // Expand, select oldest task '归档草案', collapse -> selected item stays visible & hidden count updates to 1
  await h.act(async () => { historyToggle.click() })
  await h.flush()
  const oldRow = [...sidebarRoot.querySelectorAll('button, [role="treeitem"], .omx-bot-row-main, [data-row-kind="session"]')]
    .find(el => el.textContent.includes('归档草案'))
  assert.ok(oldRow)
  await h.act(async () => { h.openSession('s-old-1') })
  await h.flush()
  await h.act(async () => { sidebarRoot.querySelector('.omx-bot-history-toggle').click() })
  await h.flush()
  assert.ok(sidebarRoot.textContent.includes('归档草案'))
  assert.equal(sidebarRoot.querySelector('.omx-bot-history-toggle')?.textContent?.trim(), '历史任务（1）')

  // Waiting popover click -> portaled to body -> Escape closes + focuses trigger without reopen loop
  const waitTrigger = sidebarRoot.querySelector('[data-omx-waiting-trigger="bot-lead"]')
  assert.ok(waitTrigger)
  await h.act(async () => { waitTrigger.click() })
  await h.flush()
  const waitPop = h.dom.window.document.body.querySelector('.omx-waiting-popover')
  assert.ok(waitPop)
  assert.match(waitPop.textContent, /等待 研发/)
  assert.match(waitPop.textContent, /#W-88/)
  assert.match(waitPop.textContent, /待审批：运行全量迁移检查/)

  await h.act(async () => {
    h.dom.window.document.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await h.flush()
  assert.equal(h.dom.window.document.body.querySelector('.omx-waiting-popover'), null)
  assert.equal(h.dom.window.document.activeElement, waitTrigger)

  // Expand collapsible search bar first, then filter tasks and verify empty state
  const searchToggle = sidebarRoot.querySelector('[data-omx-search-toggle="true"]')
  assert.ok(searchToggle)
  await h.act(async () => { searchToggle.click() })
  await h.flush()
  const searchInput = sidebarRoot.querySelector('input[placeholder="搜索 Bot 或任务"]')
  assert.ok(searchInput)
  await h.act(async () => { h.setInput(searchInput, '研发') })
  await h.flush()
  assert.ok(sidebarRoot.textContent.includes('研发'))

  await h.act(async () => { h.setInput(searchInput, '历史复盘') })
  await h.flush()
  assert.ok(sidebarRoot.textContent.includes('历史复盘'))
  assert.equal(sidebarRoot.textContent.includes('摘要整理'), false)

  await h.act(async () => { h.setInput(searchInput, 'zzz-no-match') })
  await h.flush()
  assert.ok(sidebarRoot.textContent.includes('未找到匹配的 Bot 或任务'))

  await h.act(async () => { h.setInput(searchInput, '') })
  await h.flush()
  assert.equal(sidebarRoot.textContent.includes('未找到匹配的 Bot 或任务'), false)
})
