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

async function compileWave2Bundle() {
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

const BUNDLE_CODE = await compileWave2Bundle()

function mountWave2Ui(t, { initialSnapshot, selectedSessionId = 's-lead', finishGuardResponse = null } = {}) {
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
  let guardActive = Boolean(finishGuardResponse)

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

  const fetcher = async (path, options = {}) => {
    const method = options.method ?? 'GET'
    const body = options.body ? JSON.parse(options.body) : undefined
    requests.push({ path: String(path), method, body })

    if (String(path) === '/omnimux/bots' && method === 'GET') {
      return Response.json({ ok: true, snapshot: structuredClone(db) })
    }
    const approveMatch = /^\/omnimux\/bots\/approvals\/([^/]+)\/resolve$/.exec(String(path))
    if (approveMatch && method === 'POST') {
      const id = decodeURIComponent(approveMatch[1])
      db.approvals = (db.approvals ?? []).filter(a => a.id !== id)
      events.emit('omnimux:bots-approval')
      return Response.json({ ok: true, result: { approvalId: id, outcome: body.decision, reason: body.reason } })
    }
    const resumeMatch = /^\/omnimux\/bots\/works\/([^/]+)\/resume$/.exec(String(path))
    if (resumeMatch && method === 'POST') {
      const id = decodeURIComponent(resumeMatch[1])
      db.pausedWorks = (db.pausedWorks ?? []).filter(w => w.id !== id)
      events.emit('omnimux:bots-changed')
      return Response.json({ ok: true, result: { resumed: true, resumedWorkIds: [id], queuedWorkIds: [] } })
    }
    const cancelMatch = /^\/omnimux\/bots\/works\/([^/]+)\/cancel$/.exec(String(path))
    if (cancelMatch && method === 'POST') {
      const id = decodeURIComponent(cancelMatch[1])
      db.pausedWorks = (db.pausedWorks ?? []).filter(w => w.id !== id)
      events.emit('omnimux:bots-changed')
      return Response.json({ ok: true, result: { cancelled: true, workId: id } })
    }
    if (String(path) === '/omnimux/bots' && method === 'POST') {
      if (body?.action === 'finishTask') {
        if (guardActive && body.force !== true) {
          return Response.json({ ok: false, code: 'busy', details: finishGuardResponse }, { status: 409 })
        }
        guardActive = false
        const bot = (db.bots ?? []).find(b => b.id === body.botId)
        const task = bot?.tasks?.find(item => item.id === body.taskId)
        if (task) {
          task.status = 'done'
          if (body.force) task.cancelCause = 'force_finish'
        }
        const taskView = (db.tasks ?? []).find(item => item.id === body.taskId)
        if (taskView) {
          taskView.status = 'done'
          delete taskView.askState
          if (body.force) taskView.cancelCause = 'force_finish'
        }
        events.emit('omnimux:bots-changed')
        return Response.json({ ok: true, result: { taskId: body.taskId, sessionId: body.expectedSessionId } })
      }
      return Response.json({ ok: true, result: {} })
    }
    return Response.json({ ok: false, code: 'not-found' }, { status: 404 })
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
    byId: new Map([[selectedSessionId, { retainedBy: { mainView: 1 } }]]),
  })
  const sessionsHook = selector => selector({
    ids: sessionsStore.getSnapshot().ids,
    byId: { [selectedSessionId]: { retainedBy: { mainView: 1 } } },
  })
  const workspacesStore = createMiniStore({ items: [{ workspaceId: 'ws-1', title: 'OmniMux' }] })
  const statusStore = createMiniStore(new Map())
  const tabStore = createMiniStore({ tab: { navigation: { params: { sessionId: selectedSessionId } } } })
  const panelStore = createMiniStore({ activePanelId: null })
  const currentSessionRef = { current: selectedSessionId }

  const openSession = sid => {
    openedSessions.push(sid)
    currentSessionRef.current = sid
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
      })),
      React.createElement('div', { 'data-testid': 'inspector-root' }, React.createElement(ui.BotInspector, {
        t: tFn,
        useTabInfo: () => tabStore(),
        useBots: botsHook,
        useSessionStatus: statusStore,
        botsClient: client,
        openSession,
        run: client.run,
      })),
    ))
  }

  return {
    dom,
    container,
    client,
    requests,
    openedSessions,
    openedRooms,
    openSession,
    async mount() {
      await act(async () => {
        await client.refresh()
        renderApp()
      })
      await act(async () => { await Promise.resolve() })
    },
    act: fn => act(fn),
    async flush() {
      await act(async () => {
        await new Promise(r => setTimeout(r, 10))
      })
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

test('G7 + G5: sidebar AttentionInbox aggregates cross-Bot items, filters tabs, sends reject reason, navigates, and handles 2-step Escape', async t => {
  const h = mountWave2Ui(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        { id: 'bot-lead', name: '主编', role: 'Lead', workspaceId: 'ws-1', sessionId: 's-lead', segments: [], tasks: [] },
        { id: 'bot-dev', name: '研发', role: 'Dev', workspaceId: 'ws-1', sessionId: 's-dev', segments: [], tasks: [] },
      ],
      mainBotIds: ['bot-lead'],
      sections: [],
      rooms: [],
      privateArchives: [],
      ownedSessionIds: ['s-lead', 's-dev', 's-t1'],
      blockedSessionIds: [],
      approvals: [
        { id: 'app-1', botId: 'bot-lead', taskId: 't1', taskTitle: '重构网关', sessionId: 's-t1', toolName: 'bash', reason: 'Run deploy script', at: 100, answerable: true },
        { id: 'app-2', botId: 'bot-dev', sessionId: 's-dev', toolName: 'write', reason: 'Write config', at: 200, answerable: true },
      ],
      pausedWorks: [
        { id: 'w-p1', ref: 'W7', from: 'bot-lead', fromName: '主编', to: 'bot-dev', toName: '研发', sessionId: 's-dev', reason: 'interrupted_tools', kind: 'needs_verification', goal: '核验中断写入', at: 150 },
      ],
      tasks: [],
      works: [],
      recentStoppedWorks: [],
    },
  })
  await h.mount()

  const trigger = h.container.querySelector('[data-omx-attention-trigger="true"]')
  assert.ok(trigger)
  assert.match(trigger.textContent, /待处理/)
  assert.match(trigger.textContent, /3/)

  await h.act(async () => { trigger.click() })
  await h.flush()

  const pop = h.dom.window.document.body.querySelector('.omx-attention-popover')
  assert.ok(pop)
  assert.equal(pop.textContent.includes('·'), false)
  assert.equal(pop.querySelectorAll('[data-attention-kind]').length, 3)

  // Filter tabs
  const approvalsTab = [...pop.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('待审批'))
  await h.act(async () => { approvalsTab.click() })
  await h.flush()
  assert.equal(pop.querySelectorAll('[data-attention-kind="approval"]').length, 2)
  assert.equal(pop.querySelectorAll('[data-attention-kind="paused"]').length, 0)

  const verifyTab = [...pop.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('需核验'))
  await h.act(async () => { verifyTab.click() })
  await h.flush()
  assert.equal(pop.querySelectorAll('[data-attention-kind="paused"]').length, 1)

  const allTab = [...pop.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('全部'))
  await h.act(async () => { allTab.click() })
  await h.flush()

  // 2-step Escape test: open inline reject editor on app-1, 1st Escape closes editor only, 2nd Escape closes popover & restores focus to trigger
  const firstApprovalCard = pop.querySelectorAll('[data-attention-kind="approval"]')[0]
  const rejectBtn = [...firstApprovalCard.querySelectorAll('button')].find(b => b.textContent.trim() === '驳回')
  await h.act(async () => { rejectBtn.click() })
  await h.flush()
  assert.ok(firstApprovalCard.querySelector('.omx-reject-editor'))

  await h.act(async () => {
    h.dom.window.document.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await h.flush()
  assert.ok(h.dom.window.document.body.querySelector('.omx-attention-popover'))
  assert.equal(Boolean(firstApprovalCard.querySelector('.omx-reject-editor')), false)
  assert.equal(h.dom.window.document.activeElement, rejectBtn)

  await h.act(async () => {
    h.dom.window.document.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await h.flush()
  assert.equal(Boolean(h.dom.window.document.body.querySelector('.omx-attention-popover')), false)
  assert.equal(h.dom.window.document.activeElement, trigger)

  // Reopen, reject app-1 using quick chip + custom reason
  await h.act(async () => { trigger.click() })
  await h.flush()
  const pop2 = h.dom.window.document.body.querySelector('.omx-attention-popover')
  const card1 = pop2.querySelectorAll('[data-attention-kind="approval"]')[0]
  await h.act(async () => {
    ;[...card1.querySelectorAll('button')].find(b => b.textContent.trim() === '驳回').click()
  })
  await h.flush()
  const scopeChip = [...card1.querySelectorAll('.omx-reject-chip')].find(b => b.textContent.trim() === '范围不对')
  await h.act(async () => { scopeChip.click() })
  const reasonInput = card1.querySelector('input[placeholder="补充驳回原因（选填）"]')
  assert.equal(reasonInput.value, '范围不对')
  await h.act(async () => { h.setInput(reasonInput, '只改后端接口，不要动客户端') })
  const confirmReject = [...card1.querySelectorAll('button')].find(b => b.textContent.trim() === '确认驳回')
  assert.ok(confirmReject)
  await h.act(async () => { confirmReject.click() })
  await h.flush()

  const rejectReq = h.requests.find(r => r.path === '/omnimux/bots/approvals/app-1/resolve')
  assert.deepEqual(rejectReq.body, { decision: 'rejected', reason: '只改后端接口，不要动客户端' })

  // Allow remaining approval app-2 & resume paused work w-p1
  const card2 = pop2.querySelectorAll('[data-attention-kind="approval"]')[0]
  await h.act(async () => {
    ;[...card2.querySelectorAll('button')].find(b => b.textContent.trim() === '允许一次').click()
  })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/approvals/app-2/resolve' && r.body.decision === 'allowed-once'))

  const pausedCard = pop2.querySelector('[data-attention-kind="paused"]')
  await h.act(async () => {
    ;[...pausedCard.querySelectorAll('button')].find(b => b.textContent.trim() === '打开会话').click()
  })
  await h.flush()
  assert.equal(h.openedSessions.at(-1), 's-dev')
})

test('G5 + G6 + G1 UI: dock/header/inspector inline reject, typed cancelCause & askState badges, and Close Guard force finish', async t => {
  const h = mountWave2Ui(t, {
    selectedSessionId: 's-task-parent',
    finishGuardResponse: {
      kind: 'close_guard',
      blocked: true,
      openCalls: [{ callId: 'call-1', childWorkId: 'w-ask-1', targetBotId: 'bot-dev', summary: '核对迁移脚本' }],
      openWaits: [{ waitId: 'wt-1', kind: 'ask', targetWorkId: 'w-ask-2' }],
      pendingApprovals: [{ id: 'app-task-1', toolName: 'bash', summary: 'Run migration' }],
      activeChildTasks: [{ id: 't-child-1', title: '补齐单测', status: 'running' }],
    },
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
            { id: 't-parent', title: '发布检查', status: 'running', sessionId: 's-task-parent', workId: 'task:t-parent', segments: [], origin: 'task' },
            { id: 't-child-1', title: '补齐单测', status: 'running', sessionId: 's-child-1', parentWorkId: 'task:t-parent', segments: [], origin: 'bot-handoff' },
            { id: 't-user-stop', title: '旧方案梳理', status: 'stopped', cancelCause: 'user', sessionId: 's-u-stop', segments: [], origin: 'task' },
            { id: 't-parent-stop', title: '上游级联取消', status: 'stopped', cancelCause: 'parent_cancel', sessionId: 's-p-stop', segments: [], origin: 'bot-handoff' },
            { id: 't-timeout-stop', title: '巡检超时', status: 'stopped', cancelCause: 'timeout', sessionId: 's-to-stop', segments: [], origin: 'task' },
            { id: 't-force-done', title: '强行结单', status: 'done', cancelCause: 'force_finish', sessionId: 's-f-done', segments: [], origin: 'task' },
          ],
        },
        { id: 'bot-dev', name: '研发', role: 'Dev', workspaceId: 'ws-1', sessionId: 's-dev', segments: [], tasks: [] },
      ],
      mainBotIds: ['bot-lead'],
      sections: [],
      rooms: [],
      privateArchives: [],
      ownedSessionIds: ['s-lead', 's-dev', 's-task-parent', 's-child-1'],
      blockedSessionIds: [],
      approvals: [
        { id: 'app-task-1', botId: 'bot-lead', taskId: 't-parent', taskTitle: '发布检查', sessionId: 's-task-parent', toolName: 'bash', reason: 'Run migration', at: 100, answerable: true },
      ],
      pausedWorks: [],
      works: [
        { workId: 'w-ask-1', ref: 'W1', kind: 'delegate', fromBotId: 'bot-lead', toBotId: 'bot-dev', sessionId: 's-dev', status: 'waiting', askState: 'awaiting-answer', rootWorkId: 'task:t-parent', updatedAt: 100 },
        { workId: 'w-ask-2', ref: 'W2', kind: 'delegate', fromBotId: 'bot-lead', toBotId: 'bot-dev', sessionId: 's-dev', status: 'queued', askState: 'answered-delivered', rootWorkId: 'task:t-parent', updatedAt: 120 },
      ],
      recentStoppedWorks: [
        { workId: 'w-stopped-1', ref: 'W0', kind: 'delegate', fromBotId: 'bot-lead', toBotId: 'bot-dev', sessionId: 's-dev', status: 'stopped', cancelCause: 'timeout', rootWorkId: 'task:t-parent', updatedAt: 90 },
      ],
      tasks: [
        { id: 't-parent', botId: 'bot-lead', sessionId: 's-task-parent', title: '发布检查', status: 'running', askState: 'awaiting-answer', workId: 'task:t-parent', origin: 'task' },
        { id: 't-child-1', botId: 'bot-lead', sessionId: 's-child-1', title: '补齐单测', status: 'running', askState: 'answered-delivered', parentWorkId: 'task:t-parent', origin: 'bot-handoff' },
        { id: 't-user-stop', botId: 'bot-lead', sessionId: 's-u-stop', title: '旧方案梳理', status: 'stopped', cancelCause: 'user', origin: 'task' },
        { id: 't-parent-stop', botId: 'bot-lead', sessionId: 's-p-stop', title: '上游级联取消', status: 'stopped', cancelCause: 'parent_cancel', origin: 'bot-handoff' },
        { id: 't-timeout-stop', botId: 'bot-lead', sessionId: 's-to-stop', title: '巡检超时', status: 'stopped', cancelCause: 'timeout', origin: 'task' },
        { id: 't-force-done', botId: 'bot-lead', sessionId: 's-f-done', title: '强行结单', status: 'done', cancelCause: 'force_finish', origin: 'task' },
      ],
    },
  })
  await h.mount()

  const headerRoot = h.container.querySelector('[data-testid="header-root"]')
  const dockRoot = h.container.querySelector('[data-testid="dock-root"]')
  const inspectorRoot = h.container.querySelector('[data-testid="inspector-root"]')

  // 1. G1 Close Guard UI in BotInspector Overview
  const finishBtn = [...inspectorRoot.querySelectorAll('button')].find(b => b.textContent.trim() === '结束任务')
  assert.ok(finishBtn)
  await h.act(async () => { finishBtn.click() })
  await h.flush()

  const guardCard = inspectorRoot.querySelector('.omx-close-guard-card')
  assert.ok(guardCard)
  assert.match(guardCard.textContent, /存在未完成依赖/)
  assert.match(guardCard.textContent, /核对迁移脚本/)
  assert.match(guardCard.textContent, /补齐单测/)
  assert.equal(Boolean(inspectorRoot.querySelector('.omx-bot-toast')), false)

  // Keep waiting dismisses card cleanly
  const keepBtn = [...guardCard.querySelectorAll('button')].find(b => b.textContent.trim() === '继续等待')
  await h.act(async () => { keepBtn.click() })
  await h.flush()
  assert.equal(Boolean(inspectorRoot.querySelector('.omx-close-guard-card')), false)

  // Trigger Close Guard again and force finish
  await h.act(async () => { finishBtn.click() })
  await h.flush()
  const guardCard2 = inspectorRoot.querySelector('.omx-close-guard-card')
  const forceBtn = [...guardCard2.querySelectorAll('button')].find(b => b.textContent.trim() === '强制结束任务')
  await h.act(async () => { forceBtn.click() })
  await h.flush()

  const forceReq = h.requests.find(r => r.method === 'POST' && r.body?.action === 'finishTask' && r.body?.force === true)
  assert.ok(forceReq)
  assert.equal(Boolean(inspectorRoot.querySelector('.omx-close-guard-card')), false)

  // 2. G6 badges in TaskHeaderBar popover + 2-step Escape on inline reject in TaskHeaderBar popover
  const pillBtn = headerRoot.querySelector('.omx-task-pill')
  await h.act(async () => { pillBtn.click() })
  await h.flush()
  const headerPopover = h.dom.window.document.body.querySelector('.omx-task-popover')
  assert.ok(headerPopover)
  assert.match(headerPopover.textContent, /待回复/)
  assert.match(headerPopover.textContent, /已送达等待中/)
  assert.match(headerPopover.textContent, /超时中止/)
  assert.match(headerPopover.textContent, /强制结束/)

  const popRejectBtn = [...headerPopover.querySelectorAll('.omx-approval-card button')].find(b => b.textContent.trim() === '驳回')
  await h.act(async () => { popRejectBtn.click() })
  await h.flush()
  assert.ok(headerPopover.querySelector('.omx-reject-editor'))
  await h.act(async () => {
    h.dom.window.document.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await h.flush()
  assert.ok(h.dom.window.document.body.querySelector('.omx-task-popover'))
  assert.equal(Boolean(headerPopover.querySelector('.omx-reject-editor')), false)
  await h.act(async () => {
    h.dom.window.document.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await h.flush()
  assert.equal(Boolean(h.dom.window.document.body.querySelector('.omx-task-popover')), false)

  // 3. Switch BotInspector to Tasks tab and check all 4 typed cancelCause + askState badges & inline reject editor
  await h.act(async () => { h.openSession('s-lead') })
  await h.flush()
  const tasksTab = [...inspectorRoot.querySelectorAll('[role="tab"]')].find(b => b.textContent.includes('任务'))
  await h.act(async () => { tasksTab.click() })
  await h.flush()
  assert.match(inspectorRoot.textContent, /用户中止/)
  assert.match(inspectorRoot.textContent, /上游取消/)
  assert.match(inspectorRoot.textContent, /超时中止/)
  assert.match(inspectorRoot.textContent, /强制结束/)
  assert.match(inspectorRoot.textContent, /待回复/)
  assert.match(inspectorRoot.textContent, /已送达等待中/)

  // Reject approval in TaskActionDock with preset chip '先给方案'
  const dockRejectBtn = [...dockRoot.querySelectorAll('.omx-approval-card button')].find(b => b.textContent.trim() === '驳回')
  await h.act(async () => { dockRejectBtn.click() })
  await h.flush()
  const planChip = [...dockRoot.querySelectorAll('.omx-reject-chip')].find(b => b.textContent.trim() === '先给方案')
  await h.act(async () => { planChip.click() })
  const dockConfirmReject = [...dockRoot.querySelectorAll('button')].find(b => b.textContent.trim() === '确认驳回')
  await h.act(async () => { dockConfirmReject.click() })
  await h.flush()

  const dockRejectReq = h.requests.find(r => r.path === '/omnimux/bots/approvals/app-task-1/resolve')
  assert.deepEqual(dockRejectReq.body, { decision: 'rejected', reason: '先给方案' })
})
