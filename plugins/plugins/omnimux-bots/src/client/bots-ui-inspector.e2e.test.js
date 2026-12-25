import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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

async function compileInspectorBundle() {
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
        export { BotInspector } from './inspector.jsx'
        export { GroupDrawer } from './GroupDrawer.jsx'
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

const BUNDLE_CODE = await compileInspectorBundle()

const SAMPLE_CATALOGS = {
  models: [
    { ref: 'deepseek/deepseek-chat', label: 'DeepSeek Chat', selectable: true, reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } },
  ],
  agentPresets: [],
  permissions: {
    options: [
      { value: 'read-only', name: 'Read only' },
      { value: 'ask', name: 'Ask' },
    ],
    defaultPreset: 'ask',
  },
}

const makeTranslator = dict => (key, params) => {
  const tpl = dict[key] ?? key
  if (!params) return tpl
  return String(tpl).replace(/\{(\w+)\}/g, (_m, k) => String(params[k] ?? ''))
}

function mountDom(t) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  })
  const prevGlobals = new Map()
  const setGlobal = (key, val) => {
    prevGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true })
  }
  dom.window.matchMedia = () => ({ matches: false, media: '', addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  dom.window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const pendingRafs = new Set()
  dom.window.requestAnimationFrame = cb => {
    const id = setTimeout(() => {
      pendingRafs.delete(id)
      cb(Date.now())
    }, 0)
    pendingRafs.add(id)
    return id
  }
  dom.window.cancelAnimationFrame = id => {
    pendingRafs.delete(id)
    clearTimeout(id)
  }
  const observers = []
  dom.window.IntersectionObserver = class {
    constructor(cb) { this.cb = cb; observers.push(this) }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  setGlobal('window', dom.window)
  setGlobal('document', dom.window.document)
  setGlobal('Element', dom.window.Element)
  setGlobal('HTMLElement', dom.window.HTMLElement)
  setGlobal('Node', dom.window.Node)
  setGlobal('Event', dom.window.Event)
  setGlobal('MouseEvent', dom.window.MouseEvent)
  setGlobal('PointerEvent', dom.window.PointerEvent ?? dom.window.MouseEvent)
  setGlobal('KeyboardEvent', dom.window.KeyboardEvent)
  setGlobal('ResizeObserver', dom.window.ResizeObserver)
  setGlobal('IntersectionObserver', dom.window.IntersectionObserver)
  setGlobal('requestAnimationFrame', dom.window.requestAnimationFrame)
  setGlobal('cancelAnimationFrame', dom.window.cancelAnimationFrame)
  setGlobal('getComputedStyle', dom.window.getComputedStyle.bind(dom.window))
  setGlobal('IS_REACT_ACT_ENVIRONMENT', true)

  const React = require('react')
  const { createRoot } = require('react-dom/client')
  const module = { exports: {} }
  const fn = runInThisContext(`(function (require, module, exports) { ${BUNDLE_CODE}\n})`)
  fn(require, module, module.exports)
  const container = dom.window.document.getElementById('root')
  const root = createRoot(container)
  const flush = (ms = 0) => React.act(async () => { await new Promise(r => setTimeout(r, ms)) })

  t.after(async () => {
    for (const id of pendingRafs) clearTimeout(id)
    pendingRafs.clear()
    await React.act(async () => { root.unmount() })
    dom.window.close()
    for (const [key, desc] of prevGlobals.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else delete globalThis[key]
    }
  })

  return { dom, React, root, container, observers, mod: module.exports, t: makeTranslator(module.exports.zh), act: React.act, flush }
}

function makeInspectorSnapshot({ readOnly = false } = {}) {
  const activeTasks = Array.from({ length: 6 }, (_, i) => ({
    id: `t-act-${i + 1}`,
    title: `活跃任务 ${i + 1}`,
    status: 'running',
    sessionId: `s-t-act-${i + 1}`,
    segments: [],
    origin: 'task',
    model: 'deepseek/deepseek-chat',
    effort: 'high',
    liveTool: i === 0 ? { name: 'read_file' } : undefined,
  }))
  const completedTasks = Array.from({ length: 6 }, (_, i) => ({
    id: `t-done-${i + 1}`,
    title: `完成任务 ${i + 1}`,
    status: 'done',
    sessionId: `s-t-done-${i + 1}`,
    segments: [],
    origin: 'task',
  }))
  const pausedWorks = Array.from({ length: 6 }, (_, i) => ({
    id: `pw-${i + 1}`,
    ref: `P${i + 1}`,
    from: 'b-lead',
    to: 'b-dev',
    fromName: '主策划',
    toName: '研发',
    reason: 'needs_verification',
    question: `确认步骤 ${i + 1}`,
    at: Date.now() - (i + 1) * 10000,
  }))
  return {
    readOnly,
    bots: [
      {
        id: 'b-lead',
        name: '主策划',
        role: '方案统筹',
        sessionId: 's-lead',
        color: 'blue',
        workDir: '/projects/demo',
        extraDirs: [],
        instructions: '保持证据可核查。',
        model: 'deepseek/deepseek-chat',
        effort: 'high',
        permission: 'ask',
        segments: [],
        tasks: [...activeTasks, ...completedTasks],
      },
      {
        id: 'b-dev',
        name: '研发',
        role: '实现',
        sessionId: 's-dev',
        color: 'green',
        workDir: '/projects/demo',
        extraDirs: [],
        segments: [],
        tasks: [],
      },
    ],
    mainBotIds: ['b-lead'],
    sections: [{ id: 'sec-1', name: '核心小组', order: 0 }],
    rooms: [],
    privateArchives: [],
    tasks: [...activeTasks, ...completedTasks].map(item => ({ ...item, botId: 'b-lead' })),
    works: [
      { workId: 'w-1', ref: 'W1', fromBotId: 'b-lead', toBotId: 'b-dev', status: 'running', sessionId: 's-w-1', model: 'deepseek/deepseek-chat', liveTool: { name: 'edit_file' } },
    ],
    recentStoppedWorks: [],
    pausedWorks,
    approvals: [
      { id: 'app-1', botId: 'b-lead', sessionId: 's-lead', toolName: 'run_command', taskTitle: '关键发布', reason: '需要确认执行命令', answerable: true },
    ],
    waiting: {
      'b-lead': { waits: [] },
    },
    prefs: {},
  }
}

test('PR 1: BotInspector sticky header, 36px status dot, activity-first folding, collapsible tasks, and 4 inset settings groups', async t => {
  const h = mountDom(t)
  const snapshot = makeInspectorSnapshot()
  const opened = []
  const commands = []
  const client = {
    resolveApproval: async () => ({ ok: true }),
    resumeWork: async () => ({ ok: true }),
    cancelWork: async () => ({ ok: true }),
    stopTask: async () => ({ ok: true }),
    readCatalogs: async () => SAMPLE_CATALOGS,
  }

  const render = (snap = snapshot) => h.root.render(h.React.createElement(h.mod.BotInspector, {
    t: h.t,
    useTabInfo: () => ({ tab: { navigation: { params: { sessionId: 's-lead' } } } }),
    useBots: sel => sel(snap),
    useSessionStatus: sel => sel(new Map([['s-lead', { running: false }]])),
    botsClient: client,
    openSession: id => opened.push(id),
    run: async cmd => { commands.push(cmd); return { ok: true, bot: snap.bots[0] } },
    readCatalogs: async () => SAMPLE_CATALOGS,
  }))

  await h.act(async () => { render() })
  await h.flush()

  // Sticky scroll-under hairline via IntersectionObserver & scroll fallback
  const sticky = h.container.querySelector('.omx-bot-inspector-sticky')
  assert.ok(sticky)
  assert.equal(sticky.getAttribute('data-scrolled-under'), null)
  const inspector = h.container.querySelector('.omx-bot-inspector')
  inspector.scrollTop = 48
  await h.act(async () => {
    inspector.dispatchEvent(new h.dom.window.Event('scroll'))
  })
  assert.equal(sticky.getAttribute('data-scrolled-under'), 'true')
  // Async IntersectionObserver reporting intersecting while scrollTop > 2 must keep hairline
  inspector.scrollTop = 8
  const lastObs = h.observers.at(-1)
  assert.ok(lastObs)
  await h.act(async () => {
    lastObs.cb([{ isIntersecting: true }])
  })
  assert.equal(sticky.getAttribute('data-scrolled-under'), 'true')
  inspector.scrollTop = 0
  await h.act(async () => {
    lastObs.cb([{ isIntersecting: true }])
  })
  assert.equal(sticky.getAttribute('data-scrolled-under'), null)

  // Header identity contract: role isolated, status text without middot, 36px clickable avatar dot
  assert.equal(h.container.querySelector('.omx-bot-inspector-role')?.textContent?.trim(), '方案统筹')
  assert.equal(h.container.querySelector('.omx-bot-inspector-title-row')?.textContent?.includes('方案统筹'), false)
  const statusEl = h.container.querySelector('.omx-bot-inspector-status')
  assert.ok(statusEl)
  assert.equal(statusEl.getAttribute('data-state'), 'waiting')
  assert.equal(statusEl.textContent.includes('·'), false)
  assert.match(statusEl.textContent, /1 项待审批/)
  assert.ok(h.container.querySelector('.omx-bot-inspector-header [aria-label="编辑 Bot"]'))
  assert.ok(h.container.querySelector('.omx-bot-inspector-header [aria-label="删除 Bot"]'))
  const dot = h.container.querySelector('.omx-bot-header-status-dot')
  assert.equal(dot?.getAttribute('data-state'), 'waiting')
  const avatarBtn = h.container.querySelector('.omx-bot-header-avatar-btn')
  assert.ok(avatarBtn)
  await h.act(async () => { avatarBtn.click() })
  await h.flush()
  assert.equal(commands.some(c => c.action === 'updateBot' && c.avatar?.shape), true)

  // Overview activity-first: approval never folded; 6 paused items fold to 5 + toggle
  const needsYou = h.container.querySelector('.omx-inspector-needs-you')
  assert.ok(needsYou)
  assert.equal(needsYou.querySelectorAll('.omx-approval-card').length, 1)
  assert.equal(needsYou.querySelectorAll('.omx-pause-card').length, 5)
  const expandNeedsBtn = [...needsYou.querySelectorAll('button')].find(b => b.textContent.includes('展开其余 1 项'))
  assert.ok(expandNeedsBtn)
  await h.act(async () => { expandNeedsBtn.click() })
  assert.equal(needsYou.querySelectorAll('.omx-pause-card').length, 6)

  // Running now: WorkerLiveMeta visible, 7 items fold to 5 + direct open
  const runningSec = h.container.querySelector('.omx-inspector-running')
  assert.ok(runningSec)
  assert.equal(runningSec.querySelectorAll('.omx-inspector-running-row').length, 5)
  assert.match(runningSec.textContent, /正在调用 read_file/)
  const firstRowMain = runningSec.querySelector('button.omx-panel-row-main')
  assert.ok(firstRowMain)
  await h.act(async () => { firstRowMain.click() })
  assert.equal(opened[0], 's-t-act-1')
  const expandRunBtn = [...runningSec.querySelectorAll('button')].find(b => b.textContent.includes('展开其余 2 项'))
  assert.ok(expandRunBtn)
  await h.act(async () => { expandRunBtn.click() })
  const allRunRows = [...runningSec.querySelectorAll('.omx-inspector-running-row')]
  assert.equal(allRunRows.length, 7)
  assert.equal(allRunRows[0].getAttribute('data-has-icon'), 'true')
  assert.equal(allRunRows[6].getAttribute('data-has-icon'), null)

  // Tasks tab: non-collapsible approvals; >5 completed tasks default collapsed & toggleable
  const tabs = [...h.container.querySelectorAll('.omx-bot-inspector [role="tab"]')]
  assert.deepEqual(tabs.map(b => b.textContent.replace(/\d+/g, '').trim()), ['概览', '任务', '记忆', '设置'])
  await h.act(async () => { tabs[1].click() })
  await h.flush()
  const sectionTriggers = [...h.container.querySelectorAll('.omx-panel-section-trigger')]
  const completedTrigger = sectionTriggers.find(b => b.textContent.includes('已结束任务'))
  assert.ok(completedTrigger)
  assert.equal(completedTrigger.getAttribute('aria-expanded'), 'false')
  await h.act(async () => { completedTrigger.click() })
  assert.equal(completedTrigger.getAttribute('aria-expanded'), 'true')
  assert.match(h.container.textContent, /完成任务 6/)
  const approvalsSec = [...h.container.querySelectorAll('.omx-panel-section')].find(s => s.textContent.includes('后台审批'))
  assert.equal(approvalsSec?.querySelector('.omx-panel-section-trigger'), null)

  // Settings tab: 4 InsetGroups + danger zone
  await h.act(async () => { tabs[3].click() })
  await h.flush()
  const groupTitles = [...h.container.querySelectorAll('.omx-inset-group-title')].map(el => el.textContent.trim())
  assert.deepEqual(groupTitles, ['身份与外观', '运行与权限', '工作区与目录', '团队与隐私', '危险操作'])

  // Read-only disables header avatar button
  await h.act(async () => { render(makeInspectorSnapshot({ readOnly: true })) })
  await h.flush()
  assert.equal(h.container.querySelector('.omx-bot-header-avatar-btn')?.disabled, true)

  // Switching to a bot with <=5 completed tasks resets defaultOpen to true
  const smallSnap = makeInspectorSnapshot()
  smallSnap.bots = [
    {
      ...smallSnap.bots[1],
      tasks: [
        { id: 't-small-done', title: '轻量完成项', status: 'done', sessionId: 's-small-done', segments: [], origin: 'task' },
      ],
    },
  ]
  smallSnap.tasks = [{ id: 't-small-done', botId: 'b-dev', title: '轻量完成项', status: 'done', sessionId: 's-small-done', origin: 'task' }]
  smallSnap.works = []
  smallSnap.pausedWorks = []
  smallSnap.approvals = []
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.BotInspector, {
      t: h.t,
      useTabInfo: () => ({ tab: { navigation: { params: { sessionId: 's-dev' } } } }),
      useBots: sel => sel(smallSnap),
      useSessionStatus: sel => sel(new Map([['s-dev', { running: false }]])),
      botsClient: client,
      openSession: id => opened.push(id),
      run: async cmd => { commands.push(cmd); return { ok: true, bot: smallSnap.bots[0] } },
      readCatalogs: async () => SAMPLE_CATALOGS,
    }))
  })
  await h.flush()
  const devTabs = [...h.container.querySelectorAll('.omx-bot-inspector [role="tab"]')]
  await h.act(async () => { devTabs[1].click() })
  await h.flush()
  const devCompletedTrigger = [...h.container.querySelectorAll('.omx-panel-section-trigger')].find(b => b.textContent.includes('已结束任务'))
  assert.ok(devCompletedTrigger)
  assert.equal(devCompletedTrigger.getAttribute('aria-expanded'), 'true')
  assert.match(h.container.textContent, /轻量完成项/)
})

test('PR 1: GroupDrawer sticky avatar-cluster header, inset settings groups, and collapsible task sections', async t => {
  const h = mountDom(t)
  const bots = [
    { id: 'b1', name: '主编', color: 'blue' },
    { id: 'b2', name: '研发', color: 'green' },
    { id: 'b3', name: '测试', color: 'violet' },
    { id: 'b4', name: '运营', color: 'orange' },
  ]
  const room = {
    id: 'r-1',
    name: '发布协作群',
    members: ['b1', 'b2', 'b3', 'b4'],
    admin: 'b1',
    mode: 'admin',
    permission: 'ask',
    workDir: '/projects/release',
    extraDirs: [],
    notice: '上线前完成回归。',
    tasks: {
      't-1': { id: 't-1', botId: 'b2', goal: '运行端到端验证', status: 'active' },
      ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`p-${i}`, { id: `p-${i}`, botId: 'b3', goal: `历史项 ${i + 1}`, status: 'done' }])),
    },
    todos: [],
  }
  const renderDrawer = activeTab => h.root.render(h.React.createElement(h.mod.GroupDrawer, {
    open: true,
    activeTab,
    onTabChange: () => {},
    onClose: () => {},
    room,
    bots,
    sections: [],
    delegations: [
      { workId: 'w-1', ref: 'W1', fromBotId: 'b1', toBotId: 'b2', status: 'running', title: '核对构建产物' },
    ],
    readOnly: false,
    botsClient: {},
    readCatalogs: async () => SAMPLE_CATALOGS,
    openSession: () => {},
    t: h.t,
  }))

  await h.act(async () => { renderDrawer('settings') })
  await h.flush()
  assert.ok(h.container.querySelector('.omx-room-drawer-sticky'))
  assert.equal(h.container.querySelector('.omx-room-drawer-content .omx-room-drawer-sticky'), null)
  assert.equal(h.container.querySelectorAll('.omx-drawer-avatar-cluster .omx-drawer-avatar-item').length, 3)
  const summary = h.container.querySelector('.omx-room-drawer-summary')?.textContent ?? ''
  assert.match(summary, /4 位成员/)
  assert.equal(summary.includes('·'), false)
  const groupTitles = [...h.container.querySelectorAll('.omx-inset-group-title')].map(el => el.textContent.trim())
  assert.deepEqual(groupTitles, ['目标', '基础信息与成员', '回复与权限', '工作区与公告', '危险操作'])
  const saveBtn = [...h.container.querySelectorAll('.omx-room-drawer button')].find(b => b.textContent.trim() === '保存')
  assert.equal(saveBtn, undefined)

  await h.act(async () => { renderDrawer('tasks') })
  await h.flush()
  assert.ok(h.container.querySelector('.omx-room-delegations-card'))
  const pastTrigger = [...h.container.querySelectorAll('.omx-panel-section-trigger')].find(b => b.textContent.includes('历史任务'))
  assert.ok(pastTrigger)
  assert.equal(pastTrigger.getAttribute('aria-expanded'), 'false')
  await h.act(async () => { pastTrigger.click() })
  assert.equal(pastTrigger.getAttribute('aria-expanded'), 'true')

  // Narrow viewport (<960) renders sticky header outside .omx-room-drawer-content inside Drawer sheet
  const prevWidth = h.dom.window.innerWidth
  Object.defineProperty(h.dom.window, 'innerWidth', { value: 390, configurable: true, writable: true })
  await h.act(async () => {
    h.dom.window.dispatchEvent(new h.dom.window.Event('resize'))
  })
  await h.flush()
  const sheet = h.dom.window.document.body.querySelector('.omx-room-drawer-sheet')
  assert.ok(sheet)
  assert.ok(sheet.querySelector('.omx-room-drawer-sticky'))
  assert.equal(sheet.querySelector('.omx-room-drawer-content .omx-room-drawer-sticky'), null)
  Object.defineProperty(h.dom.window, 'innerWidth', { value: prevWidth, configurable: true, writable: true })
})

test('PR 1: PanelStickyHeader skips overflow-y visible wrapper when binding scroll listener', async t => {
  const h = mountDom(t)
  const mod = await esbuild.build({
    absWorkingDir: here,
    stdin: {
      contents: `export { PanelStickyHeader } from './PanelPrimitives.jsx'`,
      resolveDir: here,
      loader: 'js',
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    plugins: [dshPrimitivesForTest()],
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
    nodePaths: [join(repoRoot, 'node_modules'), join(here, '../../node_modules')],
    logLevel: 'silent',
  })
  const m = { exports: {} }
  runInThisContext(`(function (require, module, exports) { ${mod.outputFiles[0].text}\n})`)(require, m, m.exports)

  await h.act(async () => {
    h.root.render(h.React.createElement(
      'div',
      { id: 'scroller', style: { overflowY: 'auto' } },
      h.React.createElement(
        'div',
        { id: 'visible-wrap', style: { overflowY: 'visible' } },
        h.React.createElement(m.exports.PanelStickyHeader, { className: 'probe-head' }, h.React.createElement('span', null, 'Header')),
      ),
    ))
  })
  await h.flush()
  const visibleWrap = h.container.querySelector('#visible-wrap')
  Object.defineProperty(visibleWrap, 'scrollHeight', { value: 500, configurable: true })
  Object.defineProperty(visibleWrap, 'clientHeight', { value: 200, configurable: true })
  const scroller = h.container.querySelector('#scroller')
  const head = h.container.querySelector('.probe-head')
  // Remount so findScrollContainer sees visibleWrap scrollHeight > clientHeight
  await h.act(async () => {
    h.root.render(null)
  })
  await h.act(async () => {
    h.root.render(h.React.createElement(
      'div',
      { id: 'scroller-2', style: { overflowY: 'auto' } },
      h.React.createElement(
        'div',
        {
          id: 'visible-wrap-2',
          style: { overflowY: 'visible' },
          ref: el => {
            if (!el) return
            Object.defineProperty(el, 'scrollHeight', { value: 500, configurable: true })
            Object.defineProperty(el, 'clientHeight', { value: 200, configurable: true })
          },
        },
        h.React.createElement(m.exports.PanelStickyHeader, { className: 'probe-head-2' }, h.React.createElement('span', null, 'Header')),
      ),
    ))
  })
  await h.flush()
  const scroller2 = h.container.querySelector('#scroller-2')
  const head2 = h.container.querySelector('.probe-head-2')
  assert.ok(scroller && head && scroller2 && head2)
  scroller2.scrollTop = 32
  await h.act(async () => {
    scroller2.dispatchEvent(new h.dom.window.Event('scroll'))
  })
  assert.equal(head2.getAttribute('data-scrolled-under'), 'true')
})

test('PR 1: styles.css container queries and locales stay compliant with DESIGN.md v3.0', () => {
  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  const localesSrc = readFileSync(join(here, 'locales.js'), 'utf8')
  const primitivesSrc = readFileSync(join(here, 'PanelPrimitives.jsx'), 'utf8')
  assert.match(primitivesSrc, /SPDX-License-Identifier:\s*AGPL-3\.0-only/)
  assert.match(css, /\.omx-bot-inspector\s*\{[^}]*container-type:\s*inline-size;/s)
  assert.match(css, /\.omx-room-drawer\s*\{[^}]*container-type:\s*inline-size;/s)
  assert.match(css, /\.omx-room-drawer-sheet\s+\.omx-room-drawer-content\s*\{[^}]*container-type:\s*inline-size;/s)
  assert.match(css, /\.omx-room-drawer-sheet\s+\.omx-drawer-avatar-item\s*\{[^}]*var\(--dsw-alias-bg-layer-2\)/s)
  assert.match(css, /@container\s+omx-panel\s+\(max-width:\s*350px\)/)
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(/i.test(css), false)
  assert.equal(/transition\s*:\s*all\b/i.test(css), false)
  assert.equal(/background:\s*var\(--dsw-alias-bg-layer-1\)/.test(css), false)
  assert.equal(localesSrc.includes('\u00b7'), false)

  const newKeys = [
    'inspectorStatusApprovals', 'inspectorStatusPaused', 'inspectorStatusWaiting',
    'inspectorStatusRunning', 'inspectorStatusIdle', 'inspectorNeedsYou',
    'inspectorRunningNow', 'inspectorProfileGroup', 'panelShowMore', 'panelShowLess',
    'settingsGroupIdentity', 'settingsGroupRuntime', 'settingsGroupWorkspace',
    'settingsGroupTeamPrivacy', 'settingsGroupDanger', 'groupDrawerSummary',
    'groupSettingsGroupIdentity', 'groupSettingsGroupPolicy', 'groupSettingsGroupWorkspace',
  ]
  for (const key of newKeys) {
    const matches = localesSrc.match(new RegExp(`^\\s*${key}:`, 'gm')) ?? []
    assert.equal(matches.length, 2, `locale key ${key} must exist in both zh and en`)
  }
})
