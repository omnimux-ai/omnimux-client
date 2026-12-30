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
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import {
  HOVER_CARD_WIDTH,
  HOVER_OPEN_DELAY_MS,
  computeHoverCardPosition,
  formatFullRelativeTime,
  formatShortRelativeTime,
  inHoverCardGraceArea,
  resolveBotSidebarSubtitle,
} from './bot-hover-card.js'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../..')
const require = createRequire(import.meta.url)

async function compileSidebarBundle() {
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
        export { BotTree } from './tree.jsx'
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

const BUNDLE_CODE = await compileSidebarBundle()

const makeTranslator = dict => (key, params) => {
  const tpl = dict[key] ?? key
  if (!params) return tpl
  return String(tpl).replace(/\{(\w+)\}/g, (_m, k) => String(params[k] ?? ''))
}

function mountSidebar(t) {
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
  dom.window.requestAnimationFrame = cb => setTimeout(cb, 0)
  dom.window.cancelAnimationFrame = id => clearTimeout(id)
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
  setGlobal('requestAnimationFrame', dom.window.requestAnimationFrame)
  setGlobal('cancelAnimationFrame', dom.window.cancelAnimationFrame)
  setGlobal('getComputedStyle', dom.window.getComputedStyle.bind(dom.window))
  setGlobal('IS_REACT_ACT_ENVIRONMENT', true)

  const React = require('react')
  const { createRoot } = require('react-dom/client')
  const module = { exports: {} }
  const fn = runInThisContext(`(function (require, module, exports) { ${BUNDLE_CODE}\n})`)
  fn(require, module, module.exports)
  const root = createRoot(dom.window.document.getElementById('root'))

  t.after(async () => {
    await React.act(async () => { root.unmount() })
    dom.window.close()
    for (const [key, desc] of prevGlobals.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else delete globalThis[key]
    }
  })

  return { dom, React, root, mod: module.exports }
}

test('bot-hover-card helpers: grace corridor, positioning, compact/full times, and subtitle priority', () => {
  const card = { left: 256, top: 80, right: 560, bottom: 200 }
  assert.equal(inHoverCardGraceArea({ x: 300, y: 120 }, { x: 240, y: 100 }, card), true)
  assert.equal(inHoverCardGraceArea({ x: 248, y: 100 }, { x: 240, y: 100 }, card), true)
  assert.equal(inHoverCardGraceArea({ x: 100, y: 400 }, { x: 240, y: 100 }, card), false)

  // Right placement preferred
  const rightPos = computeHoverCardPosition({ left: 0, right: 240, top: 100, bottom: 152, width: 240, height: 52 }, { height: 140 }, { width: 1280, height: 800 })
  assert.equal(rightPos.left, 248)
  assert.equal(rightPos.width, HOVER_CARD_WIDTH)

  // Flip left when right room is tight
  const flipPos = computeHoverCardPosition({ left: 700, right: 940, top: 100, bottom: 152, width: 240, height: 52 }, { height: 140 }, { width: 1000, height: 800 })
  assert.equal(flipPos.left, 700 - HOVER_CARD_WIDTH - 8)

  // Narrow viewport clamps below/within margin
  const narrowPos = computeHoverCardPosition({ left: 16, right: 374, top: 60, bottom: 112, width: 358, height: 52 }, { height: 140 }, { width: 390, height: 844 })
  assert.ok(narrowPos.left >= 8 && narrowPos.left + narrowPos.width <= 382)
  assert.equal(narrowPos.top, 120)

  const zh = makeTranslator({
    sidebarJustNow: '刚刚',
    sidebarShortMins: '{count}分',
    sidebarShortHours: '{count}时',
    sidebarShortDays: '{count}天',
    sidebarMinsAgo: '{count} 分钟前',
    sidebarHoursAgo: '{count} 小时前',
    sidebarDaysAgo: '{count} 天前',
    sidebarPendingCount: '{count} 项待确认',
    sidebarRunningTasks: '{count} 项运行中',
    running: '运行中',
  })
  const now = 1_700_000_000_000
  assert.equal(formatShortRelativeTime(now - 10_000, zh, now), '刚刚')
  assert.equal(formatShortRelativeTime(now - 5 * 60_000, zh, now), '5分')
  assert.equal(formatShortRelativeTime(now - 2 * 3600_000, zh, now), '2时')
  assert.equal(formatShortRelativeTime(now - 26 * 86_400_000, zh, now), '26天')
  assert.equal(formatFullRelativeTime(now - 26 * 86_400_000, zh, now), '26 天前')

  assert.deepEqual(resolveBotSidebarSubtitle({ bot: { role: '主编' }, activity: { lastMessagePreview: '你好' }, hasUrgent: true, displayUrgent: 2, t: zh }), { text: '2 项待确认', urgent: true })
  assert.deepEqual(resolveBotSidebarSubtitle({ bot: { role: '主编' }, activity: { lastMessagePreview: '你好' }, liveStatus: 'running', runningCount: 1, t: zh }), { text: '运行中', urgent: false })
  assert.deepEqual(resolveBotSidebarSubtitle({ bot: { role: '主编' }, activity: { lastMessagePreview: '你好！你想让我先跟进哪项社媒工作？' }, liveStatus: 'idle', t: zh }), { text: '你好！你想让我先跟进哪项社媒工作？', urgent: false })
  assert.deepEqual(resolveBotSidebarSubtitle({ bot: { role: '研究复盘', instructions: '首行指令' }, activity: {}, liveStatus: 'idle', t: zh }), { text: '研究复盘', urgent: false })
  assert.deepEqual(resolveBotSidebarSubtitle({ bot: { instructions: '\n第一行说明\n第二行' }, activity: {}, liveStatus: 'idle', t: zh }), { text: '第一行说明', urgent: false })
})

test('BotTree 1:1 header, collapsible search, expanded 主聊天 exclusive highlight, idle dot removal, and hover card', async t => {
  const { dom, React, root, mod } = mountSidebar(t)
  const tr = makeTranslator(mod.zh)
  const now = Date.now()
  const baseSnapshot = {
    phase: 'ready',
    bots: [
      { id: 'b-lead', name: '社媒运营负责人', role: '运营统筹', color: 'cyan', sessionId: 's-lead', instructions: '统筹社媒排期', tasks: [] },
      { id: 'b-test', name: '测试专员', role: '质量检查', color: 'orange', sessionId: 's-test', tasks: [] },
      { id: 'b-alert', name: '发布审核专家', role: '发布审核', color: 'green', sessionId: 's-alert', tasks: [] },
    ],
    mainBotIds: ['b-lead'],
    sections: [],
    rooms: [
      { id: 'r-empty', name: '测试', members: ['b-test', 'b-lead'], createdAt: now - 30 * 86_400_000 },
      { id: 'r-active', name: '社媒运营团队', members: ['b-lead', 'b-test'], createdAt: now - 20 * 86_400_000 },
    ],
    roomRows: [
      { id: 'r-active', lastRow: { ts: now - 18 * 86_400_000, text: '你好，我是社媒运营团队的助理' } },
    ],
    privateArchives: [{ id: 'arch-1', name: '已归档隐私助手' }],
    approvals: [{ id: 'ap-1', botId: 'b-alert', sessionId: 's-alert', toolName: 'bash', reason: '发布确认' }],
    pausedWorks: [],
    waiting: {},
    botActivity: {
      'b-lead': { lastMessagePreview: '你好！你想让我先跟进哪项社媒工作？', lastActivityAt: now - 26 * 86_400_000, runningTaskCount: 0, pendingApprovalCount: 0 },
      'b-test': { lastMessagePreview: 'Interrupted by user', lastActivityAt: now - 16 * 86_400_000, runningTaskCount: 0, pendingApprovalCount: 0 },
      'b-alert': { lastMessagePreview: '待审核稿件', lastActivityAt: now - 19 * 86_400_000, runningTaskCount: 0, pendingApprovalCount: 1 },
    },
  }

  let selectedId = 's-lead'
  const render = (snap = baseSnapshot, sel = selectedId) => React.act(async () => {
    root.render(React.createElement(mod.BotTree, {
      t: tr,
      wide: true,
      expandSidebar() {},
      useBots: fn => fn(snap),
      useSessions: fn => fn({ ids: [sel], byId: { [sel]: { retainedBy: { mainView: 1 } } } }),
      useWorkspaces: fn => fn({ items: [] }),
      useSessionStatus: fn => fn(new Map()),
      run: async () => ({}),
      refresh() {},
      openSession: id => { selectedId = id },
      openRoom() {},
      createGroup: async () => ({}),
    }))
  })

  await render()
  const doc = dom.window.document

  // Header minimalism: Bots title without (内测版), no count, no chevron when expanded; search hidden at rest
  const header = doc.querySelector('.omx-bots-header-line')
  assert.ok(header)
  const titleBtn = header.querySelector('.omx-bot-group')
  assert.equal(titleBtn.textContent.trim(), 'Bots')
  assert.equal(titleBtn.querySelector('svg'), null)
  assert.equal(header.querySelector('.omx-bot-section-count'), null)
  assert.equal(doc.querySelector('.omx-bots-search-wrap'), null)
  assert.equal(header.querySelector('.omx-bots-create-trigger')?.getAttribute('data-has-alert'), 'true')

  // Collapsing Bots reveals chevron
  await React.act(async () => { titleBtn.click() })
  assert.ok(titleBtn.querySelector('svg'))
  await React.act(async () => { titleBtn.click() })
  assert.equal(titleBtn.querySelector('svg'), null)

  // + menu exposes createBot, createGroup, createSection, TeamSettings (with archive badge)
  const createBtn = header.querySelector('button[aria-label="新建"]')
  await React.act(async () => { createBtn.click() })
  const menu = doc.querySelector('.omx-bot-create-menu')
  assert.ok(menu)
  assert.deepEqual(
    [...menu.querySelectorAll('[role="menuitem"]')].map(el => el.getAttribute('aria-label')),
    ['新建 Bot', '新建群聊', '新建分组', '团队设置'],
  )
  assert.equal(menu.querySelector('.omx-team-archives-badge')?.textContent?.trim(), '1')
  await React.act(async () => {
    doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  assert.equal(doc.querySelector('.omx-bot-create-menu'), null)

  // Collapsible search toggle -> clear -> Escape restores focus
  const searchToggle = header.querySelector('[data-omx-search-toggle="true"]')
  await React.act(async () => { searchToggle.click() })
  const searchInput = doc.querySelector('.omx-bots-search-wrap input[type="search"]')
  assert.ok(searchInput)
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
  await React.act(async () => {
    setter.call(searchInput, '测试')
    searchInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
  assert.ok(doc.querySelector('.omx-bots-search-clear'))
  await React.act(async () => { doc.querySelector('.omx-bots-search-clear').click() })
  assert.equal(searchInput.value, '')
  await React.act(async () => {
    searchInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  assert.equal(doc.querySelector('.omx-bots-search-wrap'), null)
  assert.equal(doc.activeElement, searchToggle)

  // Active Bot expands to [🏠 主聊天   26天] with exclusive aria-current="page"; timestamp stays on parent
  const leadWrap = doc.querySelector('div[data-row-kind="bot"][data-bot-id="b-lead"]')
  const leadParentBtn = leadWrap.querySelector('button.omx-bot-session[data-row-kind="bot"]')
  const leadHomeBtn = leadWrap.querySelector('button[data-sub-kind="home"]')
  assert.equal(leadParentBtn.getAttribute('aria-current'), null)
  assert.equal(leadHomeBtn.getAttribute('aria-current'), 'page')
  assert.equal(leadHomeBtn.querySelector('.omx-bot-row-name')?.textContent, '主聊天')
  assert.equal(leadParentBtn.querySelector('.omx-bot-row-time')?.textContent, '26天')
  assert.equal(leadHomeBtn.querySelector('.omx-bot-row-time')?.textContent, '26天')
  assert.equal(leadParentBtn.querySelector('.omx-bot-main-badge'), null)
  assert.equal(leadParentBtn.querySelector('.omx-bot-role-tag'), null)
  assert.equal(leadParentBtn.querySelector('.omx-bot-status-dot'), null)

  // Inactive Bot stays collapsed and has zero idle grey dot
  const testWrap = doc.querySelector('div[data-row-kind="bot"][data-bot-id="b-test"]')
  assert.equal(testWrap.querySelector('.omx-bot-children').parentElement.hasAttribute('hidden'), true)
  assert.equal(testWrap.querySelector('.omx-bot-status-dot'), null)
  assert.equal(testWrap.querySelector('.omx-bot-row-sub')?.textContent, 'Interrupted by user')

  // Alert Bot shows corner dot on avatar slot and numeric urgent badge
  const alertBtn = doc.querySelector('button.omx-bot-session[data-row-kind="bot"][data-bot-id="b-alert"]')
  assert.equal(alertBtn.querySelector('.omx-bot-avatar-corner-dot')?.getAttribute('data-state'), 'waitingApproval')
  assert.equal(alertBtn.querySelector('.omx-bot-urgent-badge')?.textContent?.trim(), '1')

  // Empty group omits timestamp and member count badge; active group shows 18天
  const emptyGrp = doc.querySelector('button.omx-bot-session[data-row-kind="group"][data-room-id="r-empty"]')
  assert.equal(emptyGrp.querySelector('.omx-bot-row-time'), null)
  assert.equal(emptyGrp.querySelector('.omx-bot-section-count'), null)
  assert.equal(emptyGrp.querySelector('.omx-bot-status-dot'), null)
  const activeGrp = doc.querySelector('button.omx-bot-session[data-row-kind="group"][data-room-id="r-active"]')
  assert.equal(activeGrp.querySelector('.omx-bot-row-time')?.textContent, '18天')

  // Switching selection expands new Bot and collapses old Bot
  await render(baseSnapshot, 's-test')
  assert.equal(doc.querySelector('div[data-row-kind="bot"][data-bot-id="b-lead"] .omx-bot-children').parentElement.hasAttribute('hidden'), true)
  assert.equal(doc.querySelector('div[data-row-kind="bot"][data-bot-id="b-test"] button[data-sub-kind="home"]').getAttribute('aria-current'), 'page')

  // Delayed BotHoverCard opens after 360ms, exposes Main badge/role/full age, zero middot, stays open when moving onto end controls, closes on Escape
  const leadLine = leadParentBtn.closest('.omx-bot-line')
  const triggerPointer = (el, type, init = {}) => {
    const Ctor = dom.window.PointerEvent ?? dom.window.MouseEvent
    el.dispatchEvent(new Ctor(type, { bubbles: true, ...init }))
  }
  await React.act(async () => {
    triggerPointer(leadLine, 'pointerover')
    await new Promise(resolve => setTimeout(resolve, HOVER_OPEN_DELAY_MS + 40))
  })
  const hoverCard = doc.body.querySelector('.omx-bot-hover-popover')
  assert.ok(hoverCard)
  assert.equal(hoverCard.querySelector('.omx-bot-main-badge')?.textContent?.trim(), '主 Bot')
  assert.equal(hoverCard.querySelector('.omx-bot-role-tag')?.textContent?.trim(), '运营统筹')
  assert.match(hoverCard.textContent, /26 天前/)
  assert.equal(hoverCard.textContent.includes('·'), false)

  // Moving from SessionRow to sibling end-controls inside .omx-bot-line keeps card open;
  // only the expand/collapse chevron remains (no inline add-task button).
  const endControls = [...doc.querySelectorAll('div[data-row-kind="bot"] > .omx-bot-line > .omx-bot-row-end-controls')]
  assert.ok(endControls.length >= 1)
  for (const controls of endControls) {
    const buttons = [...controls.querySelectorAll('button')]
    assert.equal(buttons.length, 1, 'Bot row end controls should only keep the fold chevron')
    assert.equal(buttons[0].classList.contains('omx-bot-fold-btn'), true)
  }
  assert.equal(doc.querySelectorAll('.omx-bot-line .omx-bot-add-task-btn, .omx-bot-line button[aria-label="新建任务"], .omx-bot-line button[aria-label="New task"]').length, 0)
  const sidebarCss = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
  assert.match(sidebarCss, /\.omx-bot-line:hover > \.omx-bot-session\[data-row-kind='bot'\] \.omx-bot-row-body[\s\S]*?transparent 30px, currentColor 50px/)
  assert.equal(sidebarCss.includes('transparent 58px'), false)
  const endBtn = leadLine.querySelector('.omx-bot-row-end-controls button')
  await React.act(async () => {
    triggerPointer(leadLine, 'pointerout', { relatedTarget: endBtn })
  })
  assert.ok(doc.body.querySelector('.omx-bot-hover-popover'))

  await React.act(async () => {
    doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  assert.equal(doc.body.querySelector('.omx-bot-hover-popover'), null)

  // Re-open hover card and verify scroll dismisses it
  await React.act(async () => {
    triggerPointer(leadLine, 'pointerover')
    await new Promise(resolve => setTimeout(resolve, HOVER_OPEN_DELAY_MS + 40))
  })
  assert.ok(doc.body.querySelector('.omx-bot-hover-popover'))
  await React.act(async () => {
    doc.querySelector('.omx-bots-scroll').dispatchEvent(new dom.window.Event('scroll'))
  })
  assert.equal(doc.body.querySelector('.omx-bot-hover-popover'), null)
})

test('real Chromium: 1:1 sidebar layout aligns names, header, timestamps, light AA contrast, and opaque L2 popovers', async t => {
  const { dom, React, root, mod } = mountSidebar(t)
  const tr = makeTranslator(mod.zh)
  const now = Date.now()
  const snap = {
    phase: 'ready',
    bots: [
      { id: 'b-lead', name: '社媒运营负责人', role: '运营统筹', color: 'cyan', sectionId: 'sec-test', sessionId: 's-lead', tasks: [] },
      { id: 'b-test', name: '测试专员', color: 'orange', sectionId: 'sec-test', sessionId: 's-test', tasks: [] },
      { id: 'b-res', name: '社媒研究员', role: '研究复盘', color: 'green', sessionId: 's-res', tasks: [] },
      { id: 'b-copy', name: '内容创作专家', role: '内容创作', color: 'red', sessionId: 's-copy', pinned: true, tasks: [] },
      { id: 'b-vis', name: '视觉制作专家', role: '视觉制作', color: 'blue', sectionId: 'sec-plain', sessionId: 's-vis', tasks: [] },
    ],
    mainBotIds: ['b-lead'],
    sections: [
      { id: 'sec-test', name: '测试', color: 'blue', collapsed: false, order: 0 },
      { id: 'sec-plain', name: '其他', collapsed: false, order: 1 },
      { id: 'sec-collapsed', name: '已折叠', color: 'green', collapsed: true, order: 2 },
    ],
    rooms: [{ id: 'r-test', name: '测试', sectionId: 'sec-test', members: ['b-test', 'b-lead'], createdAt: now - 30 * 86_400_000 }],
    roomRows: [],
    privateArchives: [],
    approvals: [],
    pausedWorks: [],
    waiting: {},
    botActivity: {
      'b-lead': { lastMessagePreview: '你好！你想让我先跟进哪项社媒工作？', lastActivityAt: now - 26 * 86_400_000 },
      'b-test': { lastMessagePreview: 'Interrupted by user', lastActivityAt: now - 16 * 86_400_000 },
      'b-res': { lastActivityAt: now - 19 * 86_400_000 },
      'b-copy': { lastActivityAt: now - 19 * 86_400_000 },
      'b-vis': { lastActivityAt: now - 19 * 86_400_000 },
    },
  }
  await React.act(async () => {
    root.render(React.createElement(mod.BotTree, {
      t: tr,
      wide: true,
      useBots: fn => fn(snap),
      useSessions: fn => fn({ ids: ['s-lead'], byId: { 's-lead': { retainedBy: { mainView: 1 } } } }),
      useWorkspaces: fn => fn({ items: [] }),
      useSessionStatus: fn => fn(new Map()),
      run: async () => ({}),
      refresh() {},
      openSession() {},
      openRoom() {},
    }))
  })
  const markup = dom.window.document.querySelector('.omx-bots-tree-stack').outerHTML
  const stylesCss = readFileSync(join(here, 'styles.css'), 'utf8')
  const badgeCss = readFileSync(join(repoRoot, 'packages/dsh-ui-kit/src/badge/Badge.module.css'), 'utf8')
  const buttonCss = readFileSync(join(repoRoot, 'packages/dsh-ui-kit/src/button/Button.module.css'), 'utf8')

  const probeCss = `
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
      --dsw-radius-xs: 4px;
      --dsw-radius-sm: 8px;
      --dsw-radius-md: 12px;
      --dsw-radius-lg: 16px;
      --dsw-static-amber-500: rgb(240, 158, 52);
      --dsw-static-green-500: rgb(34, 197, 94);
      --dsw-static-violet-600: rgb(124, 58, 237);
      --dsw-static-red-500: rgb(239, 68, 68);
      --dsw-static-neutral-00: rgb(255, 255, 255);
      --dsw-static-neutral-850: rgb(35, 37, 42);
      --dsw-alias-bg-base: rgb(255, 255, 255);
      --dsw-specific-sidebar-fill: rgb(249, 250, 251);
      --dsw-alias-card-fill: rgb(250, 250, 250);
      --dsw-alias-card-fill-hover: rgb(245, 245, 245);
      --dsw-alias-bg-layer-2: rgb(255, 255, 255);
      --dsw-alias-bg-module-platform: rgb(245, 246, 247);
      --dsw-alias-bg-multi-select: rgb(233, 236, 241);
      --dsw-specific-menu: rgba(248, 249, 250, 0.94);
      --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
      --dsw-alias-border-l1: rgba(0, 0, 0, 0.04);
      --dsw-alias-border-l2: rgba(0, 0, 0, 0.10);
      --dsw-alias-border-l3: rgba(0, 0, 0, 0.12);
      --dsw-alias-label-primary: rgb(15, 17, 21);
      --dsw-alias-label-secondary: rgb(78, 84, 95);
      --dsw-alias-label-tertiary: rgb(129, 133, 140);
      --dsw-alias-label-on-color: rgb(255, 255, 255);
      --dsw-alias-state-warn-primary: rgb(217, 119, 6);
      --dsw-alias-state-warn-label: rgb(180, 83, 9);
      --dsw-alias-state-warn-tertiary: rgba(217, 119, 6, 0.12);
    }
    body[data-ds-dark-theme="true"] {
      --dsw-alias-bg-base: rgb(21, 21, 23);
      --dsw-specific-sidebar-fill: rgb(27, 27, 28);
      --dsw-alias-card-fill: rgb(33, 33, 35);
      --dsw-alias-card-fill-hover: rgb(41, 41, 41);
      --dsw-alias-bg-layer-2: rgb(44, 44, 46);
      --dsw-alias-bg-module-platform: rgb(53, 54, 56);
      --dsw-alias-bg-multi-select: rgb(43, 44, 46);
      --dsw-specific-menu: rgba(48, 49, 54, 0.94);
      --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
      --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
      --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
      --dsw-alias-border-l3: rgba(255, 255, 255, 0.16);
      --dsw-alias-label-primary: rgb(249, 250, 251);
      --dsw-alias-label-secondary: rgb(207, 211, 214);
      --dsw-alias-label-tertiary: rgb(173, 178, 184);
    }
    .probe-sidebar { width: 240px; height: 560px; display: flex; flex-direction: column; background: var(--dsw-specific-sidebar-fill); }
    ${badgeCss}
    ${buttonCss}
    ${stylesCss}
  `

  const res = runStyleDomProbe({
    name: 'bots-sidebar-1to1-align',
    styles: probeCss,
    viewportWidth: 1024,
    viewportHeight: 720,
    html: `
      <div class="probe-sidebar" id="probe-sidebar">${markup}</div>
      <div class="omx-bot-create-menu" id="probe-menu"></div>
      <div class="omx-bot-hover-popover" id="probe-hover"></div>
      <div class="omx-bot-options-menu" id="probe-options"></div>
      <div class="probe-sidebar" aria-hidden="true"><div class="omx-bots-tree"><div class="omx-bot-line omx-bots-header-line"><span class="omx-bots-options-wrap" data-revealed="true" id="probe-options-revealed"></span></div></div></div>
    `,
    measure: () => {
      const parseColor = str => {
        const s = String(str || '').trim()
        if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
        const mRgb = s.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i)
        if (mRgb) {
          return {
            r: Number(mRgb[1]),
            g: Number(mRgb[2]),
            b: Number(mRgb[3]),
            a: mRgb[4] === undefined ? 1 : Number(mRgb[4]),
          }
        }
        const mSrgb = s.match(/^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/i)
        if (mSrgb) {
          return {
            r: Number(mSrgb[1]) * 255,
            g: Number(mSrgb[2]) * 255,
            b: Number(mSrgb[3]) * 255,
            a: mSrgb[4] === undefined ? 1 : Number(mSrgb[4]),
          }
        }
        return null
      }
      const parseRgb = str => parseColor(str) ?? { r: 0, g: 0, b: 0, a: 0 }
      const lum = ({ r, g, b }) => {
        const ch = v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4) }
        return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)
      }
      const contrast = (c1, c2) => {
        const l1 = lum(c1), l2 = lum(c2)
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
      }

      const run = (dark, width) => {
        if (dark) document.body.setAttribute('data-ds-dark-theme', 'true')
        else document.body.removeAttribute('data-ds-dark-theme')
        const sidebar = document.getElementById('probe-sidebar')
        sidebar.style.width = `${width}px`
        const tree = sidebar.querySelector('.omx-bots-tree')
        const headerLabel = sidebar.querySelector('.omx-bot-group .omx-bot-row-name')
        const leadParent = sidebar.querySelector('button.omx-bot-session[data-bot-id="b-lead"]')
        const leadTile = leadParent.querySelector('.omx-bot-avatar-tile')
        const looseTile = sidebar.querySelector('button.omx-bot-session[data-bot-id="b-res"] .omx-bot-avatar-tile')
        const pinnedBtn = sidebar.querySelector('button.omx-bot-session[data-bot-id="b-copy"]')
        const leadHome = leadParent.closest('.omx-bot-row-wrap').querySelector('button[data-sub-kind="home"]')
        const leadTime = leadParent.querySelector('.omx-bot-row-time')
        const homeTime = leadHome.querySelector('.omx-bot-row-time')
        const subEl = leadParent.querySelector('.omx-bot-row-sub')
        const nameWidths = [...sidebar.querySelectorAll('button.omx-bot-session[data-row-kind="bot"] .omx-bot-row-name')].map(el => {
          const rowTop = el.closest('.omx-bot-row-top')
          const rowTopW = rowTop ? rowTop.getBoundingClientRect().width : 0
          const siblingsW = rowTop
            ? [...rowTop.children]
              .filter(child => child !== el)
              .reduce((sum, child) => sum + child.getBoundingClientRect().width + 5, 0)
            : 0
          return {
            text: el.textContent.trim(),
            w: el.getBoundingClientRect().width,
            scrollW: el.scrollWidth,
            clientW: el.clientWidth,
            availableW: rowTopW - siblingsW,
          }
        })
        const minFont = Math.min(...[...tree.querySelectorAll('*')].map(el => parseFloat(getComputedStyle(el).fontSize)).filter(n => n > 0))
        const menuStyle = getComputedStyle(document.getElementById('probe-menu'))
        const hoverStyle = getComputedStyle(document.getElementById('probe-hover'))
        const optionsMenuStyle = getComputedStyle(document.getElementById('probe-options'))
        const optionsWrap = sidebar.querySelector('.omx-bots-options-wrap')
        const optionsRestOpacity = optionsWrap ? Number(getComputedStyle(optionsWrap).opacity) : -1
        const optionsRevealedEl = document.getElementById('probe-options-revealed')
        const optionsRevealedOpacity = optionsRevealedEl ? Number(getComputedStyle(optionsRevealedEl).opacity) : -1
        const secTest = sidebar.querySelector('.omx-bot-section-block[data-section-id="sec-test"]')
        const secPlain = sidebar.querySelector('.omx-bot-section-block[data-section-id="sec-plain"]')
        const secCollapsed = sidebar.querySelector('.omx-bot-section-block[data-section-id="sec-collapsed"]')
        const secTestCs = getComputedStyle(secTest)
        const secPlainCs = getComputedStyle(secPlain)
        const secCollapsedCs = getComputedStyle(secCollapsed)
        const secTestTileEl = secTest.querySelector('.omx-bot-folder-icon-tile[data-color="blue"]')
        const secTestTileCs = getComputedStyle(secTestTileEl)
        return {
          overflowX: tree.scrollWidth > tree.clientWidth + 0.5,
          avatarHeaderLeftDelta: Math.abs(looseTile.getBoundingClientRect().left - headerLabel.getBoundingClientRect().left),
          folderHeaderLeftDelta: Math.abs(secTestTileEl.getBoundingClientRect().left - headerLabel.getBoundingClientRect().left),
          memberIndentDelta: leadTile.getBoundingClientRect().left - secTestTileEl.getBoundingClientRect().left,
          pinnedBgAlpha: parseColor(getComputedStyle(pinnedBtn).backgroundColor)?.a ?? -1,
          hasUngroupedLabel: Boolean(sidebar.querySelector('.omx-bot-ungrouped-label')),
          timeRightDelta: Math.abs(leadTime.getBoundingClientRect().right - homeTime.getBoundingClientRect().right),
          leadTimeOpacity: Number(getComputedStyle(leadTime).opacity),
          nameWidths,
          minFont,
          subContrast: contrast(parseRgb(getComputedStyle(subEl).color), parseRgb(getComputedStyle(sidebar).backgroundColor)),
          timeContrast: contrast(parseRgb(getComputedStyle(leadTime).color), parseRgb(getComputedStyle(sidebar).backgroundColor)),
          headerContrast: contrast(parseRgb(getComputedStyle(headerLabel).color), parseRgb(getComputedStyle(sidebar).backgroundColor)),
          menuBackdrop: menuStyle.backdropFilter || 'none',
          hoverBackdrop: hoverStyle.backdropFilter || 'none',
          optionsBackdrop: optionsMenuStyle.backdropFilter || 'none',
          menuAlpha: parseColor(menuStyle.backgroundColor)?.a ?? -1,
          hoverAlpha: parseColor(hoverStyle.backgroundColor)?.a ?? -1,
          optionsAlpha: parseColor(optionsMenuStyle.backgroundColor)?.a ?? -1,
          optionsRestOpacity,
          optionsRevealedOpacity,
          secTestBgRaw: secTestCs.backgroundColor,
          secTestBg: parseColor(secTestCs.backgroundColor),
          secPlainBgRaw: secPlainCs.backgroundColor,
          secPlainBg: parseColor(secPlainCs.backgroundColor),
          secCollapsedBgRaw: secCollapsedCs.backgroundColor,
          secCollapsedBg: parseColor(secCollapsedCs.backgroundColor),
          secTestPadX: [parseFloat(secTestCs.paddingLeft), parseFloat(secTestCs.paddingRight)],
          secPlainPadX: [parseFloat(secPlainCs.paddingLeft), parseFloat(secPlainCs.paddingRight)],
          secCollapsedPadX: [parseFloat(secCollapsedCs.paddingLeft), parseFloat(secCollapsedCs.paddingRight)],
          secTestTileBgRaw: secTestTileCs.backgroundColor,
          secTestTileBg: parseColor(secTestTileCs.backgroundColor),
        }
      }
      return {
        dark240: run(true, 240),
        light240: run(false, 240),
        dark220: run(true, 220),
        light390: run(false, 358),
      }
    },
  })

  for (const [label, m] of Object.entries(res)) {
    assert.equal(m.overflowX, false, `${label}: horizontal overflow`)
    assert.ok(m.avatarHeaderLeftDelta <= 1.5, `${label}: avatar/header left delta ${m.avatarHeaderLeftDelta}`)
    assert.ok(m.folderHeaderLeftDelta <= 1.5, `${label}: folder/header left delta ${m.folderHeaderLeftDelta}`)
    assert.ok(m.memberIndentDelta >= 10.5 && m.memberIndentDelta <= 13.5, `${label}: folder member indent ${m.memberIndentDelta}px outside 12px`)
    assert.equal(m.pinnedBgAlpha, 0, `${label}: pinned row resting background must be transparent`)
    assert.equal(m.hasUngroupedLabel, false, `${label}: must not render permanent ungrouped label`)
    assert.ok(m.timeRightDelta <= 1.5, `${label}: parent/child timestamp right delta ${m.timeRightDelta}`)
    assert.equal(m.leadTimeOpacity, 1, `${label}: expanded active Bot timestamp must stay visible at rest`)
    assert.ok(m.minFont >= 12, `${label}: min font ${m.minFont} < 12px`)
    assert.ok(m.subContrast >= 4.5, `${label}: subtitle contrast ${m.subContrast.toFixed(2)} < 4.5`)
    assert.ok(m.timeContrast >= 4.5, `${label}: timestamp contrast ${m.timeContrast.toFixed(2)} < 4.5`)
    assert.ok(m.headerContrast >= 4.5, `${label}: header contrast ${m.headerContrast.toFixed(2)} < 4.5`)
    assert.equal(m.menuBackdrop, 'none', `${label}: menu popover must not use backdrop-filter`)
    assert.equal(m.hoverBackdrop, 'none', `${label}: hover popover must not use backdrop-filter`)
    assert.equal(m.optionsBackdrop, 'none', `${label}: options popover must not use backdrop-filter`)
    assert.ok(m.menuAlpha >= 0.94, `${label}: menu alpha ${m.menuAlpha} < 0.94`)
    assert.ok(m.hoverAlpha >= 0.94, `${label}: hover alpha ${m.hoverAlpha} < 0.94`)
    assert.ok(m.optionsAlpha >= 0.94, `${label}: options alpha ${m.optionsAlpha} < 0.94`)
    assert.equal(m.optionsRestOpacity, 0, `${label}: options toggle must be hidden at rest`)
    assert.equal(m.optionsRevealedOpacity, 1, `${label}: options toggle must appear when revealed`)
    assert.ok(m.secTestBg !== null, `${label}: unrecognized colored section background "${m.secTestBgRaw}"`)
    assert.equal(m.secTestBg.a, 0, `${label}: colored section must have transparent resting background (got "${m.secTestBgRaw}")`)
    assert.ok(m.secPlainBg !== null, `${label}: unrecognized plain section background "${m.secPlainBgRaw}"`)
    assert.equal(m.secPlainBg.a, 0, `${label}: plain section must have transparent resting background (got "${m.secPlainBgRaw}")`)
    assert.ok(m.secCollapsedBg !== null, `${label}: unrecognized collapsed section background "${m.secCollapsedBgRaw}"`)
    assert.equal(m.secCollapsedBg.a, 0, `${label}: collapsed section must have transparent resting background (got "${m.secCollapsedBgRaw}")`)
    assert.deepEqual(m.secTestPadX, [0, 0], `${label}: colored section must not add horizontal inset padding`)
    assert.deepEqual(m.secPlainPadX, [0, 0], `${label}: plain section must not add horizontal inset padding`)
    assert.deepEqual(m.secCollapsedPadX, [0, 0], `${label}: collapsed section must not add horizontal inset padding`)
    assert.ok(m.secTestTileBg !== null && m.secTestTileBg.a > 0, `${label}: colored folder icon tile must remain visible (got "${m.secTestTileBgRaw}")`)
    for (const item of m.nameWidths) {
      if (item.text.length >= 5) {
        assert.ok(item.availableW >= 72, `${label}: long name "${item.text}" available width ${item.availableW}px < 72px`)
        assert.ok(item.scrollW <= item.clientW + 0.5 || item.clientW >= 72, `${label}: long name "${item.text}" truncated at ${item.clientW}px (scroll ${item.scrollW}px)`)
      }
    }
  }
})
