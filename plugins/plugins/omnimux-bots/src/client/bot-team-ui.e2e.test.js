import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { JSDOM } from 'jsdom'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../..')
const require = createRequire(import.meta.url)

async function compileClientUiBundle() {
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
        export { createBotClient, isMainBot, ownSession } from './store.js'
        export { BotTree } from './tree.jsx'
        export { BotInspector } from './inspector.jsx'
        export { TaskHeaderBar, TaskActionDock } from './TaskHeaderBar.jsx'
        export { BotFormModal, DeleteBotConfirmModal, errorKey } from './commands.jsx'
        export { zh, en } from './locales.js'
        export { default as stylesCss } from './styles.css'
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
    plugins: [katexCssStub],
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
    nodePaths: [join(repoRoot, 'node_modules'), join(here, '../../node_modules')],
    logLevel: 'silent',
  })
  return result.outputFiles[0].text
}

const BUNDLE_CODE = await compileClientUiBundle()

function mountHarness(t, { initialWorkspaces = [{ workspaceId: 'ws-1', title: 'Lantern' }], initialSnapshot } = {}) {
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

  for (const key of [
    'window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent',
    'CustomEvent', 'getComputedStyle', 'DOMParser', 'MutationObserver', 'ResizeObserver',
    'requestAnimationFrame', 'cancelAnimationFrame',
  ]) {
    setGlobal(key, dom.window[key])
  }
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true, writable: true })

  const mod = { exports: {} }
  const fn = new Function('require', 'module', 'exports', BUNDLE_CODE)
  fn(require, mod, mod.exports)
  const ui = mod.exports

  const React = require('react')
  const { act } = React
  const { createRoot } = require('react-dom/client')

  const db = initialSnapshot
    ? {
        readOnly: false,
        tasks: [],
        works: [],
        pausedWorks: [],
        waiting: {},
        approvals: [],
        ...structuredClone(initialSnapshot),
      }
    : {
        revision: 1,
        bots: [],
        mainBotIds: [],
        sections: [],
        rooms: [],
        privateArchives: [],
        prefs: {},
        ownedSessionIds: [],
        blockedSessionIds: [],
        readOnly: false,
        tasks: [],
        works: [],
        pausedWorks: [],
        waiting: {},
        approvals: [],
      }

  const reportContents = new Map()
  const requests = []
  let seq = 1
  const events = {
    listeners: new Map(),
    subscribe(ev, listener) {
      if (!this.listeners.has(ev)) this.listeners.set(ev, new Set())
      this.listeners.get(ev).add(listener)
      return () => this.listeners.get(ev).delete(listener)
    },
    emit(ev) {
      for (const listener of this.listeners.get(ev) ?? []) listener()
    },
  }

  function recomputeOwned() {
    const ids = []
    for (const bot of db.bots) {
      ids.push(bot.sessionId)
      for (const seg of bot.segments ?? []) ids.push(seg.sessionId)
      for (const task of bot.tasks ?? []) {
        ids.push(task.sessionId)
        for (const seg of task.segments ?? []) ids.push(seg.sessionId)
      }
    }
    db.ownedSessionIds = ids
  }

  let nextActionError = null
  let nextSubrouteError = null
  const catalogsData = {
    models: [
      {
        ref: 'deepseek/deepseek-chat',
        label: 'DeepSeek Chat',
        selectable: true,
        reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
      },
      {
        ref: 'anthropic/claude-opus',
        label: 'Claude Opus',
        selectable: true,
        reasoning: { efforts: [{ id: 'high', name: 'High' }] },
      },
      {
        ref: 'openai/gpt-5',
        label: 'GPT-5',
        selectable: false,
        needsKey: true,
        reasoning: { efforts: [{ id: 'high', name: 'High' }] },
      },
    ],
    agentPresets: [
      { id: 'editorial', name: 'Editorial Lead' },
      { id: 'broken-preset', name: 'Legacy Preset', broken: true },
    ],
    permissions: {
      options: [
        { value: 'read-only', name: 'Read only' },
        { value: 'ask', name: 'Ask' },
        { value: 'review', name: 'Review' },
      ],
      defaultPreset: 'ask',
    },
  }

  async function fetcher(url, options = {}) {
    const pathStr = String(url)
    const parsedBody = options.body ? JSON.parse(options.body) : undefined
    const headers = Object.fromEntries(new Headers(options.headers).entries())
    requests.push({ path: pathStr, method: options.method ?? 'GET', headers, body: parsedBody })

    if (pathStr.startsWith('/omnimux/bots/catalogs')) {
      return Response.json({ ok: true, result: catalogsData })
    }
    const reportMatch = /^\/omnimux\/bots\/tasks\/([^/]+)\/report(?:\?(.*))?$/.exec(pathStr)
    if (reportMatch && (options.method ?? 'GET') === 'GET') {
      const taskId = decodeURIComponent(reportMatch[1])
      const params = new URLSearchParams(reportMatch[2] ?? '')
      const offset = Number(params.get('offset') ?? 0)
      const limit = Number(params.get('limit') ?? 8000)
      const fullText = reportContents.get(taskId) ?? 'Default task report output'
      const chunk = fullText.slice(offset, offset + limit)
      return Response.json({
        ok: true,
        result: {
          taskId,
          title: taskId,
          status: 'running',
          totalLength: fullText.length,
          offset,
          limit,
          hasMore: offset + chunk.length < fullText.length,
          content: chunk,
        },
      })
    }
    if (options.method === 'POST' && pathStr.startsWith('/omnimux/bots/')) {
      assert.equal(headers['content-type'], 'application/json')
      if (nextSubrouteError) {
        const code = nextSubrouteError
        nextSubrouteError = null
        return Response.json({ ok: false, code }, { status: 409 })
      }
    }
    const sendMatch = /^\/omnimux\/bots\/tasks\/([^/]+)\/send$/.exec(pathStr)
    if (sendMatch && options.method === 'POST') {
      const taskId = decodeURIComponent(sendMatch[1])
      return Response.json({ ok: true, result: { taskId, botId: 'bot-1', sessionId: 's-task' } })
    }
    const stopMatch = /^\/omnimux\/bots\/tasks\/([^/]+)\/stop$/.exec(pathStr)
    if (stopMatch && options.method === 'POST') {
      const taskId = decodeURIComponent(stopMatch[1])
      for (const bot of db.bots) {
        const tItem = (bot.tasks ?? []).find(x => x.id === taskId)
        if (tItem) tItem.status = 'stopped'
      }
      for (const tItem of db.tasks ?? []) {
        if (tItem.id === taskId) tItem.status = 'stopped'
      }
      events.emit('omnimux:bots-changed')
      return Response.json({ ok: true, result: { stopped: true, taskId } })
    }
    if (pathStr === '/omnimux/bots/fg-handoff' && options.method === 'POST') {
      const bot = db.bots.find(b => b.id === parsedBody.botId)
      assert.ok(bot)
      const taskId = `task-fg-${++seq}`
      const sessionId = `s-fg-${seq}`
      const createdTask = {
        id: taskId,
        botId: bot.id,
        sessionId,
        title: '后台接续任务',
        status: 'running',
        origin: 'fg-handoff',
        startedAt: Date.now(),
        segments: [],
      }
      bot.tasks = [...(bot.tasks ?? []), createdTask]
      db.tasks = [...(db.tasks ?? []), createdTask]
      recomputeOwned()
      events.emit('omnimux:bots-changed')
      return Response.json({ ok: true, result: { sessionId, taskId, moved: true } })
    }
    const resumeMatch = /^\/omnimux\/bots\/works\/([^/]+)\/resume$/.exec(pathStr)
    if (resumeMatch && options.method === 'POST') {
      const workId = decodeURIComponent(resumeMatch[1])
      db.pausedWorks = (db.pausedWorks ?? []).filter(w => w.id !== workId)
      events.emit('omnimux:bots-changed')
      return Response.json({ ok: true, result: { resumed: true, resumedWorkIds: [workId], queuedWorkIds: [workId] } })
    }
    const cancelMatch = /^\/omnimux\/bots\/works\/([^/]+)\/cancel$/.exec(pathStr)
    if (cancelMatch && options.method === 'POST') {
      const workId = decodeURIComponent(cancelMatch[1])
      db.pausedWorks = (db.pausedWorks ?? []).filter(w => w.id !== workId)
      db.works = (db.works ?? []).filter(w => w.workId !== workId)
      events.emit('omnimux:bots-changed')
      return Response.json({ ok: true, result: { cancelled: true, workId } })
    }
    const approveMatch = /^\/omnimux\/bots\/approvals\/([^/]+)\/resolve$/.exec(pathStr)
    if (approveMatch && options.method === 'POST') {
      const approvalId = decodeURIComponent(approveMatch[1])
      db.approvals = (db.approvals ?? []).filter(a => a.id !== approvalId)
      events.emit('omnimux:bots-approval')
      return Response.json({ ok: true, result: { approvalId, outcome: parsedBody.decision } })
    }
    if (pathStr === '/omnimux/bots' && !options.body) {
      return Response.json({ ok: true, snapshot: structuredClone(db) })
    }
    if ((pathStr === '/omnimux/bots' || pathStr === '/omnimux/bots/actions') && options.method === 'POST') {
      if (nextActionError) {
        const code = nextActionError
        nextActionError = null
        return Response.json({ ok: false, code }, { status: 409 })
      }
      if (parsedBody.action === 'createBot') {
        const id = `bot-${++seq}`
        const sessionId = `session-${id}`
        let sectionId = parsedBody.sectionId
        if (!sectionId && parsedBody.section) {
          sectionId = `sec-${++seq}`
          db.sections.push({ id: sectionId, name: parsedBody.section, order: db.sections.length, color: 'blue' })
        }
        const created = {
          id,
          name: parsedBody.name,
          role: parsedBody.role,
          instructions: parsedBody.instructions,
          workspaceId: parsedBody.workspaceId,
          workDir: parsedBody.workDir ?? '/tmp/ws',
          extraDirs: parsedBody.extraDirs ?? [],
          model: parsedBody.model,
          effort: parsedBody.effort,
          agentPreset: parsedBody.agentPreset,
          permission: parsedBody.permission,
          color: parsedBody.color,
          sectionId,
          sessionId,
          segments: [{ sessionId: `${sessionId}-p0`, endedAt: 1700000000000 }],
          tasks: [],
        }
        db.bots.push(created)
        if (parsedBody.main || db.mainBotIds.length === 0) {
          db.mainBotIds.push(id)
        }
        recomputeOwned()
        events.emit('omnimux:bots-changed')
        return Response.json({ ok: true, result: { botId: id, sessionId } })
      }
      if (parsedBody.action === 'updateBot') {
        const bot = db.bots.find(b => b.id === parsedBody.botId)
        assert.ok(bot)
        for (const [k, v] of Object.entries(parsedBody)) {
          if (k === 'action' || k === 'botId' || k === 'requestId') continue
          if (v === null) delete bot[k]
          else bot[k] = v
        }
        events.emit('omnimux:bots-changed')
        return Response.json({ ok: true, result: { bot } })
      }
      if (parsedBody.action === 'deleteBot') {
        db.bots = db.bots.filter(b => b.id !== parsedBody.botId)
        db.mainBotIds = db.mainBotIds.filter(id => id !== parsedBody.botId)
        recomputeOwned()
        events.emit('omnimux:bots-changed')
        return Response.json({ ok: true, result: { deletedBotId: parsedBody.botId } })
      }
      if (parsedBody.action === 'saveSection') {
        let sec = db.sections.find(s => s.id === parsedBody.id)
        if (!sec) {
          sec = { id: `sec-${++seq}`, name: parsedBody.name, order: db.sections.length, color: parsedBody.color ?? 'blue' }
          db.sections.push(sec)
        } else {
          if (parsedBody.name !== undefined) sec.name = parsedBody.name
          if (typeof parsedBody.collapsed === 'boolean') sec.collapsed = parsedBody.collapsed
        }
        events.emit('omnimux:bots-changed')
        return Response.json({ ok: true, result: { section: sec } })
      }
      if (parsedBody.action === 'deleteSection') {
        db.sections = db.sections.filter(s => s.id !== parsedBody.id)
        for (const bot of db.bots) {
          if (bot.sectionId === parsedBody.id) delete bot.sectionId
        }
        events.emit('omnimux:bots-changed')
        return Response.json({ ok: true, result: { deletedSectionId: parsedBody.id } })
      }
      if (parsedBody.action === 'setMain') {
        if (parsedBody.main && !db.mainBotIds.includes(parsedBody.botId)) db.mainBotIds.push(parsedBody.botId)
        if (!parsedBody.main) db.mainBotIds = db.mainBotIds.filter(id => id !== parsedBody.botId)
        events.emit('omnimux:bots-changed')
        return Response.json({ ok: true, result: { mainBotIds: db.mainBotIds } })
      }
      if (parsedBody.action === 'stopBot') {
        return Response.json({ ok: true, result: { botId: parsedBody.botId, stoppedSessionIds: [] } })
      }
    }
    return Response.json({ ok: true, result: {} })
  }

  const client = ui.createBotClient({ fetcher, events, readStorage: () => undefined })

  function makeStore(initial) {
    let value = initial
    const listeners = new Set()
    return {
      getSnapshot: () => value,
      subscribe(fnListener) {
        listeners.add(fnListener)
        return () => listeners.delete(fnListener)
      },
      set(next) {
        value = next
        for (const fnListener of listeners) fnListener()
      },
    }
  }

  const workspacesStore = makeStore({ items: initialWorkspaces })
  const sessionsStore = makeStore({ ids: [], byId: {} })
  const statusStore = makeStore(new Map())
  const tabStore = makeStore({ tab: { navigation: { params: { sessionId: undefined } } } })
  const openedSessions = []

  const openSession = sid => {
    openedSessions.push(sid)
    sessionsStore.set({ ids: [sid], byId: { [sid]: { retainedBy: { mainView: 1 } } } })
    tabStore.set({ tab: { navigation: { params: { sessionId: sid } } } })
  }

  const translate = (key, params = {}) => String(ui.zh[key] ?? ui.en[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => params[k] ?? '')

  function App() {
    const useBots = sel => sel(React.useSyncExternalStore(client.subscribe, client.getSnapshot))
    const useSessions = sel => sel(React.useSyncExternalStore(sessionsStore.subscribe, sessionsStore.getSnapshot))
    const useWorkspaces = sel => sel(React.useSyncExternalStore(workspacesStore.subscribe, workspacesStore.getSnapshot))
    const useSessionStatus = sel => sel(React.useSyncExternalStore(statusStore.subscribe, statusStore.getSnapshot))
    const useTabInfo = () => React.useSyncExternalStore(tabStore.subscribe, tabStore.getSnapshot)
    const activeSessionId = useTabInfo().tab.navigation.params?.sessionId
    return React.createElement(
      'div',
      null,
      React.createElement(
        'div',
        { 'data-testid': 'header-actions-root' },
        React.createElement(ui.TaskHeaderBar, {
          t: translate,
          sessionId: activeSessionId,
          useBots,
          useSessionStatus,
          hooks: { bots: client },
          openSession,
        }),
      ),
      React.createElement(
        'div',
        { 'data-testid': 'input-dock-root' },
        React.createElement(ui.TaskActionDock, {
          t: translate,
          sessionId: activeSessionId,
          useBots,
          useSessionStatus,
          hooks: { bots: client },
          openSession,
        }),
      ),
      React.createElement(ui.BotTree, {
        t: translate,
        wide: true,
        expandSidebar: () => {},
        useBots,
        useSessions,
        useWorkspaces,
        useSessionStatus,
        run: client.run,
        refresh: client.refresh,
        openSession,
        readCatalogs: client.readCatalogs,
      }),
      React.createElement(ui.BotInspector, {
        t: translate,
        useTabInfo,
        useBots,
        useSessionStatus,
        hooks: { bots: client },
        openSession,
        run: client.run,
        readCatalogs: client.readCatalogs,
      }),
    )
  }

  const container = dom.window.document.getElementById('root')
  const root = createRoot(container)
  let disposed = false
  async function dispose() {
    if (disposed) return
    disposed = true
    for (const id of rafTimers) clearTimeout(id)
    rafTimers.clear()
    await act(async () => {
      root.unmount()
      await new Promise(r => setTimeout(r, 10))
    })
    client.dispose()
    dom.window.close()
    for (const [key, desc] of prevGlobals) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else delete globalThis[key]
    }
  }
  t.after(dispose)

  return {
    ui,
    dom,
    React,
    act,
    root,
    container,
    client,
    db,
    requests,
    openedSessions,
    openSession,
    reportContents,
    workspacesStore,
    statusStore,
    dispose,
    setNextActionError(code) { nextActionError = code },
    setNextSubrouteError(code) { nextSubrouteError = code },
    async mount() {
      await act(async () => {
        root.render(React.createElement(App))
        await Promise.resolve()
        await new Promise(r => setTimeout(r, 20))
      })
    },
    async flush(ms = 20) {
      await act(async () => {
        await new Promise(r => setTimeout(r, ms))
      })
    },
  }
}

test('empty state shows dual CTAs and disables 1-click default when no workspace exists', async t => {
  const noWs = mountHarness(t, { initialWorkspaces: [] })
  await noWs.mount()
  const noWsBtns = [...noWs.container.querySelectorAll('.omx-bot-onboard-actions button')]
  assert.deepEqual(noWsBtns.map(b => b.textContent.trim()), ['创建默认主 Bot', '自定义创建'])
  assert.equal(noWsBtns[0].disabled, true)
  assert.equal(noWsBtns[1].disabled, false)
  assert.match(noWs.container.textContent, /请先添加工作区/)
})

test('empty state 1-click creates default Main Bot when workspace exists with no middle dot or success toast', async t => {
  const withWs = mountHarness(t, { initialWorkspaces: [{ workspaceId: 'ws-launch', title: 'Lantern' }] })
  await withWs.mount()
  const btns = [...withWs.container.querySelectorAll('.omx-bot-onboard-actions button')]
  assert.equal(btns[0].disabled, false)

  await withWs.act(async () => {
    btns[0].click()
  })
  await withWs.flush()

  const createReq = withWs.requests.find(r => r.method === 'POST' && r.body?.action === 'createBot')
  assert.equal(createReq.body.name, '主助理')
  assert.equal(createReq.body.workspaceId, 'ws-launch')
  assert.equal(createReq.body.main, true)
  assert.equal(withWs.openedSessions.length, 1)
  assert.equal(withWs.db.mainBotIds.length, 1)

  const mainBadge = withWs.container.querySelector('.omx-bot-main-badge')
  assert.equal(mainBadge?.textContent?.trim(), '主 Bot')
  assert.equal(withWs.container.textContent.includes('·'), false)
  assert.equal(withWs.dom.window.document.body.textContent.includes('·'), false)
})

test('custom creation modal loads catalogs, disables broken/unselectable options, handles >24KB payload via /actions, and toggles collapsible sections', async t => {
  const h = mountHarness(t)
  await h.mount()

  const customBtn = [...h.container.querySelectorAll('.omx-bot-onboard-actions button')][1]
  await h.act(async () => {
    customBtn.click()
  })
  await h.flush()

  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/catalogs?fresh=1&fit=1'))
  const dialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.ok(dialog)

  // Open model dropdown and verify broken/needsKey disabled state
  const modelTrigger = dialog.querySelector('[aria-label="模型"]')
  await h.act(async () => {
    modelTrigger.click()
  })
  await h.flush()
  const menuItems = [...h.dom.window.document.querySelectorAll('[role="menu"] [role="menuitem"], [role="listbox"] [role="option"], [role="menu"] button')]
  const gptItem = menuItems.find(el => el.textContent.includes('GPT-5'))
  assert.ok(gptItem)
  assert.equal(gptItem.getAttribute('aria-disabled') === 'true' || gptItem.disabled === true, true)
  const dsItem = menuItems.find(el => el.textContent.includes('DeepSeek Chat'))
  await h.act(async () => {
    dsItem.click()
  })
  await h.flush()

  // Fill name, large instructions (>24KB), extraDir, inline section
  const nameInput = dialog.querySelector('input[placeholder="输入 Bot 名称"]')
  const extraInput = dialog.querySelector('input[placeholder="输入附加目录绝对路径"]')
  const instructionsArea = dialog.querySelector('textarea[placeholder="说明职责分工、输出标准或协作边界"]')
  const setNativeValue = (el, val) => {
    const proto = el.tagName === 'TEXTAREA' ? h.dom.window.HTMLTextAreaElement.prototype : h.dom.window.HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
    setter.call(el, val)
    el.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }))
    el.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }))
  }

  await h.act(async () => {
    setNativeValue(nameInput, '文案编导')
    setNativeValue(extraInput, '/projects/media')
  })
  const addDirBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent.trim() === '添加目录')
  await h.act(async () => {
    addDirBtn.click()
    setNativeValue(instructionsArea, 'A'.repeat(26 * 1024))
  })
  await h.flush()

  // Select "__new__" section
  const sectionTrigger = dialog.querySelector('[aria-label="所属分组"]')
  await h.act(async () => {
    sectionTrigger.click()
  })
  await h.flush()
  const newSecItem = [...h.dom.window.document.querySelectorAll('[role="menu"] button, [role="menu"] [role="menuitem"]')].find(el => el.textContent.includes('新建分组'))
  await h.act(async () => {
    newSecItem.click()
  })
  await h.flush()
  const newSecInput = dialog.querySelector('input[placeholder="输入新分组名称"]')
  await h.act(async () => {
    setNativeValue(newSecInput, '内容团队')
  })

  const submitBtn = h.dom.window.document.querySelector('button[type="submit"]')
  await h.act(async () => {
    submitBtn.click()
  })
  await h.flush()

  const postReq = h.requests.find(r => r.method === 'POST' && r.body?.action === 'createBot')
  assert.equal(postReq.path, '/omnimux/bots/actions')
  assert.equal(postReq.body.name, '文案编导')
  assert.deepEqual(postReq.body.extraDirs, ['/projects/media'])
  assert.equal(postReq.body.section, '内容团队')

  // Verify section renders and collapses cleanly
  const secToggle = h.container.querySelector('.omx-bot-section-toggle')
  assert.match(secToggle.textContent, /内容团队/)
  assert.equal(secToggle.getAttribute('aria-expanded'), 'true')
  await h.act(async () => {
    secToggle.click()
  })
  await h.flush()
  assert.equal(secToggle.getAttribute('aria-expanded'), 'false')
  const saveSecReq = h.requests.find(r => r.method === 'POST' && r.body?.action === 'saveSection')
  assert.equal(saveSecReq.body.collapsed, true)
})

test('5-tab BotInspector switches tabs, honors M4/M5/M6 placeholders, protects Main Bot deletion, and deletes via ConfirmModal', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-main',
          name: '主助理',
          role: '主编',
          color: 'green',
          sectionId: 'sec-1',
          sessionId: 's-main',
          workDir: '/projects/launch',
          extraDirs: ['/projects/media'],
          instructions: '统筹团队',
          model: 'deepseek/deepseek-chat',
          effort: 'medium',
          permission: 'ask',
          segments: [{ sessionId: 's-main-old', endedAt: 1700000000000 }],
          tasks: [{ id: 'task-1', title: '分镜评审', sessionId: 's-task-1', status: 'waiting_work', segments: [] }],
        },
        {
          id: 'bot-worker',
          name: '视觉编辑',
          role: '视觉',
          color: 'violet',
          sectionId: 'sec-1',
          sessionId: 's-worker',
          workDir: '/projects/launch',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-main'],
      sections: [{ id: 'sec-1', name: '内容创作团队', order: 0, color: 'blue' }],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-main', 's-main-old', 's-task-1', 's-worker'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  // Update live status to running for bot-worker
  await h.act(async () => {
    h.statusStore.set(new Map([['s-worker', { running: true }]]))
  })
  const workerRow = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('视觉编辑'))
  const workerDot = workerRow.querySelector('.omx-bot-status-dot')
  assert.equal(workerDot.getAttribute('data-state'), 'running')

  // Select Main Bot first
  const mainRow = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('主助理'))
  await h.act(async () => {
    mainRow.click()
  })
  await h.flush()

  const tabs = [...h.container.querySelectorAll('[role="tab"]')]
  assert.deepEqual(
    tabs.map(tab => tab.querySelector('[data-label]')?.textContent?.trim() ?? tab.textContent.trim()),
    ['概览', '任务', '记忆', '分段', '设置'],
  )

  // Main Bot delete button is guarded while bot-worker exists
  const headerDeleteBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="删除 Bot"]')
  assert.equal(headerDeleteBtn.disabled, true)

  // Check Tasks tab -> shows live M2 active task controls (no M1 placeholder)
  await h.act(async () => { tabs[1].click() })
  await h.flush()
  assert.match(h.container.textContent, /分镜评审/)
  assert.match(h.container.textContent, /活跃任务/)
  assert.match(h.container.textContent, /查看报告/)
  assert.equal(h.container.textContent.includes('M2 阶段接入'), false)

  // Check Memory tab -> honest M4 placeholder
  await h.act(async () => { tabs[2].click() })
  await h.flush()
  assert.match(h.container.textContent, /M4 阶段接入/)

  // Check Segments tab -> Part 1 & Part 2
  await h.act(async () => { tabs[3].click() })
  await h.flush()
  assert.match(h.container.textContent, /第 1 段/)
  assert.match(h.container.textContent, /第 2 段/)

  // Check Settings tab -> M5/M6 placeholders & stopBot
  await h.act(async () => { tabs[4].click() })
  await h.flush()
  assert.match(h.container.textContent, /M5 阶段接入/)
  assert.match(h.container.textContent, /M6 阶段启用/)

  // Error key coverage check
  assert.equal(h.ui.errorKey('forbidden'), 'forbidden')
  assert.equal(h.ui.errorKey('conflict'), 'conflict')
  assert.equal(h.ui.errorKey('limit'), 'limit')

  // Switch to bot-worker and delete via ConfirmModal
  const workerRowAgain = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('视觉编辑'))
  await h.act(async () => {
    workerRowAgain.click()
  })
  await h.flush()
  const deleteWorkerBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="删除 Bot"]')
  assert.equal(deleteWorkerBtn.disabled, false)
  await h.act(async () => {
    deleteWorkerBtn.click()
  })
  await h.flush()

  const confirmDialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.match(confirmDialog.textContent, /删除 Bot「视觉编辑」/)
  const confirmDeleteBtn = [...confirmDialog.querySelectorAll('button')].find(b => b.textContent.trim() === '删除 Bot')
  assert.ok(confirmDeleteBtn)
  await h.act(async () => {
    confirmDeleteBtn.click()
  })
  await h.flush()

  const delReq = h.requests.find(r => r.method === 'POST' && r.body?.action === 'deleteBot')
  assert.equal(delReq.body.botId, 'bot-worker')
  assert.equal(h.db.bots.some(b => b.id === 'bot-worker'), false)
})

test('styles.css uses allowlisted dsw tokens, zero middle dots, zero bare hex/rgba, and zero backdrop-filter', () => {
  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  assert.equal(css.includes('·'), false)
  assert.equal(css.includes('backdrop-filter'), false)
  assert.equal(css.includes('--dsw-alias-bg-elevated'), false)
  assert.equal(css.includes('--dsw-alias-bg-overlay'), false)
  assert.equal(css.includes('--dsw-alias-state-error-tertiary'), false)
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false)
  assert.equal(/\brgba?\s*\(/.test(css), false)
  assert.match(css, /overflow-x:\s*hidden/)
  assert.match(css, /overflow-wrap:\s*anywhere/)
})

test('BotInspector Settings clears unsupported effort when switching to a model that does not support it', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-reason',
          name: '推理员',
          sessionId: 's-reason',
          workDir: '/projects/launch',
          model: 'deepseek/deepseek-chat',
          effort: 'low',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-reason'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-reason'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  const row = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('推理员'))
  await h.act(async () => { row.click() })
  await h.flush()

  const settingsTab = [...h.container.querySelectorAll('[role="tab"]')][4]
  await h.act(async () => { settingsTab.click() })
  await h.flush()

  const modelTrigger = h.container.querySelector('.omx-bot-inspector [aria-label="模型"]')
  await h.act(async () => { modelTrigger.click() })
  await h.flush()

  const opusItem = [...h.dom.window.document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button')]
    .find(el => el.textContent.includes('Claude Opus'))
  assert.ok(opusItem)
  await h.act(async () => { opusItem.click() })
  await h.flush()

  const updateReq = h.requests.find(r => r.method === 'POST' && r.body?.action === 'updateBot')
  assert.equal(updateReq?.body?.model, 'anthropic/claude-opus')
  assert.equal(Object.hasOwn(updateReq?.body ?? {}, 'effort'), true)
  assert.equal(updateReq?.body?.effort, null)
  assert.equal(h.db.bots[0].effort, undefined)
})

test('BotFormModal Edit mode and BotInspector Settings clear permission via Follow default (permission: null)', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-perm',
          name: '审校员',
          sessionId: 's-perm',
          workDir: '/projects/launch',
          permission: 'ask',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-perm'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-perm'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  const row = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('审校员'))
  await h.act(async () => { row.click() })
  await h.flush()

  // 1. Clear permission from BotFormModal Edit mode
  const editBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="编辑 Bot"]')
  await h.act(async () => { editBtn.click() })
  await h.flush()

  const dialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.ok(dialog)
  const permTrigger = dialog.querySelector('[aria-label="权限预设"]')
  await h.act(async () => { permTrigger.click() })
  await h.flush()

  const defaultPermItem = [...h.dom.window.document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button')]
    .find(el => el.textContent.includes('跟随默认权限'))
  assert.ok(defaultPermItem)
  await h.act(async () => { defaultPermItem.click() })
  await h.flush()

  const saveBtn = h.dom.window.document.querySelector('button[type="submit"]')
  await h.act(async () => { saveBtn.click() })
  await h.flush()

  const modalUpdateReq = h.requests.find(r => r.method === 'POST' && r.body?.action === 'updateBot')
  assert.equal(Object.hasOwn(modalUpdateReq?.body ?? {}, 'permission'), true)
  assert.equal(modalUpdateReq?.body?.permission, null)
  assert.equal(h.db.bots[0].permission, undefined)

  // 2. Re-set permission and clear it via BotInspector Settings dropdown
  const settingsTab = [...h.container.querySelectorAll('[role="tab"]')][4]
  await h.act(async () => { settingsTab.click() })
  await h.flush()

  const settingsPermTrigger = h.container.querySelector('.omx-bot-inspector [aria-label="权限预设"]')
  await h.act(async () => { settingsPermTrigger.click() })
  await h.flush()
  const askItem = [...h.dom.window.document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button')]
    .find(el => el.textContent.trim() === 'Ask')
  assert.ok(askItem)
  await h.act(async () => { askItem.click() })
  await h.flush()
  assert.equal(h.db.bots[0].permission, 'ask')

  await h.act(async () => { settingsPermTrigger.click() })
  await h.flush()
  const clearItem = [...h.dom.window.document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button')]
    .find(el => el.textContent.includes('跟随默认权限'))
  assert.ok(clearItem)
  await h.act(async () => { clearItem.click() })
  await h.flush()

  const settingsClearReq = h.requests.filter(r => r.method === 'POST' && r.body?.action === 'updateBot').at(-1)
  assert.equal(Object.hasOwn(settingsClearReq?.body ?? {}, 'permission'), true)
  assert.equal(settingsClearReq?.body?.permission, null)
  assert.equal(h.db.bots[0].permission, undefined)
})

test('BotTree treats only-hidden bots as no visible bots so custom creation defaults Main Bot switch ON', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-hidden',
          name: '后台成员',
          sessionId: 's-hidden',
          hidden: true,
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: [],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-hidden'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  const customBtn = [...h.container.querySelectorAll('.omx-bot-onboard-actions button')][1]
  assert.equal(customBtn?.textContent?.trim(), '自定义创建')
  await h.act(async () => { customBtn.click() })
  await h.flush()

  const dialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.ok(dialog)
  const mainSwitch = dialog.querySelector('[role="switch"]')
  assert.equal(mainSwitch?.getAttribute('aria-checked'), 'true')
})

test('BotInspector resets modal state and remounts form cleanly when switching between Bots', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-alpha',
          name: 'AlphaBot',
          role: '主编',
          instructions: 'Alpha instructions',
          sessionId: 's-alpha',
          workDir: '/projects/alpha',
          segments: [],
          tasks: [],
        },
        {
          id: 'bot-beta',
          name: 'BetaBot',
          role: '视觉',
          instructions: 'Beta instructions',
          sessionId: 's-beta',
          workDir: '/projects/beta',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-alpha'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-alpha', 's-beta'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  const alphaRow = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('AlphaBot'))
  await h.act(async () => { alphaRow.click() })
  await h.flush()

  // Open Edit modal on AlphaBot
  const editBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="编辑 Bot"]')
  await h.act(async () => { editBtn.click() })
  await h.flush()
  const alphaDialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.equal(alphaDialog?.querySelector('input[placeholder="输入 Bot 名称"]')?.value, 'AlphaBot')

  // Switch to BetaBot while edit modal is open
  const betaRow = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('BetaBot'))
  await h.act(async () => { betaRow.click() })
  await h.flush()

  assert.equal(Boolean(h.dom.window.document.querySelector('[role="dialog"]')), false)

  // Re-opening Edit modal on BetaBot shows BetaBot's fresh fields
  const betaEditBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="编辑 Bot"]')
  await h.act(async () => { betaEditBtn.click() })
  await h.flush()
  const betaDialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.equal(betaDialog?.querySelector('input[placeholder="输入 Bot 名称"]')?.value, 'BetaBot')
  assert.equal(betaDialog?.querySelector('textarea[placeholder="说明职责分工、输出标准或协作边界"]')?.value, 'Beta instructions')

  // Close edit modal, open delete modal on BetaBot, then switch back to AlphaBot -> delete modal closes
  const closeBtn = betaDialog?.querySelector('[aria-label="关闭"]')
  await h.act(async () => { closeBtn.click() })
  await h.flush()
  const betaDeleteBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="删除 Bot"]')
  await h.act(async () => { betaDeleteBtn.click() })
  await h.flush()
  assert.equal(Boolean(h.dom.window.document.querySelector('[role="dialog"]')), true)

  await h.act(async () => { alphaRow.click() })
  await h.flush()
  assert.equal(Boolean(h.dom.window.document.querySelector('[role="dialog"]')), false)

  // Open newTask modal on AlphaBot, then switch to BetaBot -> newTask modal closes
  const newTaskBtn = [...h.container.querySelectorAll('.omx-bot-inspector button')].find(b => b.textContent.trim() === '新建任务')
  await h.act(async () => { newTaskBtn.click() })
  await h.flush()
  assert.equal(Boolean(h.dom.window.document.querySelector('[role="dialog"]')), true)

  await h.act(async () => { betaRow.click() })
  await h.flush()
  assert.equal(Boolean(h.dom.window.document.querySelector('[role="dialog"]')), false)
})

test('TaskHeaderBar and TaskActionDock render nothing for project sessions, portal popover to body, handle sendTask/stopTask/report pagination, fg-handoff, paused/approvals, and readOnly', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-lead',
          name: '主编',
          role: 'Lead',
          sessionId: 's-lead',
          workDir: '/projects/launch',
          segments: [],
          tasks: [
            { id: 'task-bg', title: '脚本拆解', sessionId: 's-task-bg', status: 'running', origin: 'bot-handoff', startedAt: 200, segments: [] },
            { id: 'task-done', title: '前期调研', sessionId: 's-task-done', status: 'done', origin: 'task', startedAt: 100, endedAt: 150, segments: [] },
            { id: 'task-stopped', title: '已停任务', sessionId: 's-task-stopped', status: 'stopped', origin: 'task', startedAt: 50, segments: [] },
            { id: 'task-failed', title: '失败任务', sessionId: 's-task-failed', status: 'failed', origin: 'task', startedAt: 40, segments: [] },
          ],
        },
        {
          id: 'bot-writer',
          name: '文案',
          role: 'Writer',
          sessionId: 's-writer',
          workDir: '/projects/launch',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-lead'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-lead', 's-task-bg', 's-task-done', 's-task-stopped', 's-task-failed', 's-writer'],
      blockedSessionIds: [],
      readOnly: false,
      tasks: [
        { id: 'task-bg', botId: 'bot-lead', sessionId: 's-task-bg', title: '脚本拆解', status: 'running', origin: 'bot-handoff', startedAt: 200, hasReport: true },
        { id: 'task-done', botId: 'bot-lead', sessionId: 's-task-done', title: '前期调研', status: 'done', origin: 'task', startedAt: 100, endedAt: 150, hasReport: true },
        { id: 'task-stopped', botId: 'bot-lead', sessionId: 's-task-stopped', title: '已停任务', status: 'stopped', origin: 'task', startedAt: 50, hasReport: false },
        { id: 'task-failed', botId: 'bot-lead', sessionId: 's-task-failed', title: '失败任务', status: 'failed', origin: 'task', startedAt: 40, hasReport: false },
      ],
      works: [
        { workId: 'w-active', ref: 'W1', kind: 'delegate', fromBotId: 'bot-lead', toBotId: 'bot-writer', status: 'running', rootWorkId: 'w-active', updatedAt: 200 },
      ],
      pausedWorks: [
        { id: 'w-paused', ref: 'W2', from: 'bot-lead', fromName: '主编', to: 'bot-writer', toName: '文案', reason: 'idle_loop', kind: 'no_progress', goal: '确认首段视角', at: 205 },
      ],
      waiting: { 'bot-lead': { bots: ['bot-writer'], rooms: [], for: [], waits: [{ id: 'w-active', to: 'bot-writer', name: '文案' }] } },
      approvals: [
        { id: 'app-hidden-1', sessionId: 's-task-bg', botId: 'bot-lead', taskId: 'task-bg', taskTitle: '脚本拆解', toolName: 'write', reason: 'Write outline.md', displayReason: { zh: '写入 outline.md 需要确认', en: 'Confirm write' }, answerable: true },
      ],
    },
  })
  h.reportContents.set('task-bg', `${'A'.repeat(8000)}${'B'.repeat(250)}`)
  await h.mount()

  const headerRoot = h.container.querySelector('[data-testid="header-actions-root"]')
  const dockRoot = h.container.querySelector('[data-testid="input-dock-root"]')

  // 1. Project session renders 0 DOM nodes in TaskHeaderBar and TaskActionDock
  await h.act(async () => { h.openSession('project-session-xyz') })
  await h.flush()
  assert.equal(headerRoot.children.length, 0)
  assert.equal(dockRoot.children.length, 0)

  // 2. BotTree reflects hidden task statuses (running, stopped, failed, waitingApproval) without useSessionStatus
  const leadToggle = h.container.querySelector('.omx-bot-line button[aria-expanded]')
  await h.act(async () => { leadToggle.click() })
  await h.flush()
  const taskRows = [...h.container.querySelectorAll('.omx-bot-children .omx-bot-session')]
  assert.equal(taskRows.find(el => el.textContent.includes('脚本拆解'))?.querySelector('.omx-bot-status-dot')?.getAttribute('data-state'), 'waitingApproval')
  assert.equal(taskRows.find(el => el.textContent.includes('已停任务'))?.querySelector('.omx-bot-status-dot')?.getAttribute('data-state'), 'stopped')
  assert.equal(taskRows.find(el => el.textContent.includes('失败任务'))?.querySelector('.omx-bot-status-dot')?.getAttribute('data-state'), 'failed')

  // 3. Switch to Bot foreground session (running) -> fg-handoff button & TaskHeaderBar pill + TaskActionDock cards appear
  await h.act(async () => {
    h.openSession('s-lead')
    h.statusStore.set(new Map([['s-lead', { running: true }]]))
  })
  await h.flush()

  assert.ok(dockRoot.querySelector('.omx-approval-card'))
  assert.ok(dockRoot.querySelector('.omx-pause-card'))
  assert.match(dockRoot.textContent, /写入 outline\.md 需要确认/)
  assert.match(dockRoot.textContent, /连续空转暂停/)

  // 4. Open TaskHeaderBar popover -> must portal to document.body, NOT inside headerRoot
  const pillBtn = headerRoot.querySelector('.omx-task-pill')
  assert.ok(pillBtn)
  await h.act(async () => { pillBtn.click() })
  await h.flush()

  const popover = h.dom.window.document.body.querySelector('.omx-task-popover')
  assert.ok(popover)
  assert.equal(headerRoot.contains(popover), false)
  assert.equal(h.dom.window.document.body.contains(popover), true)
  assert.equal(popover.textContent.includes('·'), false)

  // 5. sendTask error restores draft; retry succeeds
  const followUpInput = popover.querySelector('input[placeholder="输入追问或纠偏指令"]')
  const setInputVal = (el, val) => {
    const setter = Object.getOwnPropertyDescriptor(h.dom.window.HTMLInputElement.prototype, 'value').set
    setter.call(el, val)
    el.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }))
  }
  await h.act(async () => { setInputVal(followUpInput, '补充成本对比') })
  h.setNextSubrouteError('conflict')
  const sendBtn = [...popover.querySelectorAll('button')].find(b => b.textContent.trim() === '发送指令')
  await h.act(async () => { sendBtn.click() })
  await h.flush()
  assert.equal(followUpInput.value, '补充成本对比')
  assert.ok(popover.querySelector('[role="alert"]'))

  await h.act(async () => { sendBtn.click() })
  await h.flush()
  assert.equal(followUpInput.value, '')
  const sendReq = h.requests.find(r => r.path === '/omnimux/bots/tasks/task-bg/send' && r.method === 'POST')
  assert.equal(sendReq.body.text, '补充成本对比')
  assert.equal(sendReq.body.steer, true)

  // 6. TaskReportModal pagination inside popover
  const viewReportBtn = [...popover.querySelectorAll('button')].find(b => b.textContent.trim() === '查看报告')
  await h.act(async () => { viewReportBtn.click() })
  await h.flush()
  const reportPre = h.dom.window.document.querySelector('.omx-report-pre')
  assert.ok(reportPre)
  assert.equal(reportPre.textContent.length, 8000)
  const loadMoreBtn = [...h.dom.window.document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === '加载更多')
  assert.ok(loadMoreBtn)
  await h.act(async () => { loadMoreBtn.click() })
  await h.flush()
  assert.equal(h.dom.window.document.querySelector('.omx-report-pre').textContent.length, 8250)
  const closeReportBtn = [...h.dom.window.document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === '关闭')
  await h.act(async () => { closeReportBtn.click() })
  await h.flush()

  // 7. Re-open popover and stop task via popover
  await h.act(async () => { pillBtn.click() })
  await h.flush()
  const popoverReopened = h.dom.window.document.body.querySelector('.omx-task-popover')
  assert.ok(popoverReopened)
  const stopTaskBtn = [...popoverReopened.querySelectorAll('button')].find(b => b.textContent.trim() === '停止任务')
  await h.act(async () => { stopTaskBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/tasks/task-bg/stop' && r.method === 'POST'))

  // 8. Switch Bot session -> popover resets closed; switch back -> fg-handoff moves to background session
  await h.act(async () => { h.openSession('s-writer') })
  await h.flush()
  assert.equal(Boolean(h.dom.window.document.body.querySelector('.omx-task-popover')), false)

  await h.act(async () => { h.openSession('s-lead') })
  await h.flush()
  const fgBtn = [...headerRoot.querySelectorAll('button')].find(b => b.textContent.includes('转入后台'))
  assert.ok(fgBtn)
  await h.act(async () => { fgBtn.click() })
  await h.flush()
  const fgReq = h.requests.find(r => r.path === '/omnimux/bots/fg-handoff' && r.method === 'POST')
  assert.equal(fgReq.body.botId, 'bot-lead')
  assert.equal(h.openedSessions.at(-1).startsWith('s-fg-'), true)

  // 9. Switch back to s-lead and resolve approval + resume paused work in TaskActionDock
  await h.act(async () => { h.openSession('s-lead') })
  await h.flush()
  const allowBtn = [...dockRoot.querySelectorAll('button')].find(b => b.textContent.trim() === '允许一次')
  await h.act(async () => { allowBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/approvals/app-hidden-1/resolve' && r.body.decision === 'allowed-once'))
  assert.equal(Boolean(dockRoot.querySelector('.omx-approval-card')), false)

  const resumeBtn = [...dockRoot.querySelectorAll('button')].find(b => b.textContent.trim() === '继续执行')
  await h.act(async () => { resumeBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/works/w-paused/resume' && r.method === 'POST'))
  assert.equal(Boolean(dockRoot.querySelector('.omx-pause-card')), false)
  assert.equal(dockRoot.children.length, 0)

  // 10. ReadOnly secondary window disables mutating actions in TaskActionDock and TaskHeaderBar
  h.db.readOnly = true
  h.db.approvals = [{ id: 'app-ro', sessionId: 's-lead', botId: 'bot-lead', toolName: 'bash', reason: 'Run check', answerable: false }]
  h.db.pausedWorks = [{ id: 'w-ro', ref: 'W9', from: 'bot-lead', fromName: '主编', to: 'bot-writer', toName: '文案', reason: 'ask_back_limit', goal: 'Check', at: 300 }]
  await h.act(async () => {
    await h.client.refresh()
  })
  await h.flush()
  assert.match(dockRoot.textContent, /只读副窗口/)
  for (const btn of dockRoot.querySelectorAll('button')) {
    assert.equal(btn.disabled, true)
  }
  const roFgBtn = [...headerRoot.querySelectorAll('button')].find(b => b.textContent.includes('转入后台'))
  assert.equal(roFgBtn?.disabled, true)

  // 11. Opaque popover CSS rule verification
  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  assert.match(css, /\.omx-task-popover\s*\{[\s\S]*background:\s*var\(--dsw-alias-bg-layer-2\)/)
  assert.equal(h.dom.window.document.body.textContent.includes('·'), false)
})
