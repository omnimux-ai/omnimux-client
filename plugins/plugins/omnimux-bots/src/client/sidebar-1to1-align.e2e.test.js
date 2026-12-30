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

  // Moving from SessionRow to sibling end-controls inside .omx-bot-line keeps card open.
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
      { id: 'b-copy', name: '内容创作专家', role: '内容创作', color: 'red', sessionId: 's-copy', tasks: [] },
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
        const leadHome = sidebar.querySelector('button[data-sub-kind="home"]')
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
        if (optionsWrap) optionsWrap.setAttribute('data-revealed', 'true')
        const optionsRevealedOpacity = optionsWrap ? Number(getComputedStyle(optionsWrap).opacity) : -1
        if (optionsWrap) optionsWrap.removeAttribute('data-revealed')
        const secTest = sidebar.querySelector('.omx-bot-section-block[data-section-id="sec-test"]')
        const secPlain = sidebar.querySelector('.omx-bot-section-block[data-section-id="sec-plain"]')
        const secCollapsed = sidebar.querySelector('.omx-bot-section-block[data-section-id="sec-collapsed"]')
        const secTestCs = getComputedStyle(secTest)
        const secPlainCs = getComputedStyle(secPlain)
        const secCollapsedCs = getComputedStyle(secCollapsed)
        const secTestDotCs = getComputedStyle(secTest.querySelector('.omx-bot-section-dot'))
        return {
          overflowX: tree.scrollWidth > tree.clientWidth + 0.5,
          avatarHeaderLeftDelta: Math.abs(leadTile.getBoundingClientRect().left - headerLabel.getBoundingClientRect().left),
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
          secTestDotBgRaw: secTestDotCs.backgroundColor,
          secTestDotBg: parseColor(secTestDotCs.backgroundColor),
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
    assert.ok(m.secTestDotBg !== null && m.secTestDotBg.a > 0, `${label}: colored section dot must remain visible (got "${m.secTestDotBgRaw}")`)
    for (const item of m.nameWidths) {
      if (item.text.length >= 5) {
        assert.ok(item.availableW >= 72, `${label}: long name "${item.text}" available width ${item.availableW}px < 72px`)
        assert.ok(item.scrollW <= item.clientW + 0.5 || item.clientW >= 72, `${label}: long name "${item.text}" truncated at ${item.clientW}px (scroll ${item.scrollW}px)`)
      }
    }
  }
})

test('P0 Orca alignment: empty state hides orphan sections with skip/restore, Bot/Group inline rename, collapse-all, options menu, and drag-reorder undo', async t => {
  const { dom, React, root, mod } = mountSidebar(t)
  const doc = dom.window.document
  const tr = makeTranslator(mod.zh)
  const storage = new Map()
  const prevStorage = Object.getOwnPropertyDescriptor(dom.window, 'localStorage')
  Object.defineProperty(dom.window, 'localStorage', {
    value: {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: k => storage.delete(k),
    },
    configurable: true,
  })
  t.after(() => {
    if (prevStorage) Object.defineProperty(dom.window, 'localStorage', prevStorage)
  })

  const calls = []
  const groupRenames = []
  const renderTree = (snap, sel = 's-main') => React.act(async () => {
    root.render(React.createElement(mod.BotTree, {
      t: tr,
      wide: true,
      expandSidebar() {},
      useBots: fn => fn(snap),
      useSessions: fn => fn({ ids: [sel], byId: { [sel]: { retainedBy: { mainView: 1 } } } }),
      useWorkspaces: fn => fn({ items: [{ workspaceId: 'ws-1', title: 'Workspace' }] }),
      useSessionStatus: fn => fn(new Map()),
      run: async payload => { calls.push(payload); return { ok: true } },
      refresh() {},
      openSession() {},
      openRoom() {},
      createGroup: async () => ({}),
      updateGroup: async (roomId, patch) => { groupRenames.push({ roomId, patch }); return { id: roomId, ...patch } },
    }))
  })

  // 1. Empty state hides orphan section and supports Skip -> Restore
  await renderTree({
    phase: 'ready',
    bots: [],
    mainBotIds: [],
    sections: [{ id: 'sec-test', name: '测试', color: 'blue', order: 0 }],
    rooms: [],
    roomRows: [],
    privateArchives: [],
    approvals: [],
    pausedWorks: [],
    waiting: {},
    botActivity: {},
  })
  assert.ok(doc.querySelector('.omx-bot-onboard-card'))
  assert.equal(doc.querySelectorAll('.omx-bot-onboard-mascot').length, 3)
  assert.equal(doc.querySelectorAll('.omx-bot-section-block').length, 0)
  assert.equal(doc.querySelector('[data-omx-collapse-all="true"]'), null)
  assert.equal(doc.querySelector('[data-omx-options-toggle="true"]'), null)

  const skipBtn = [...doc.querySelectorAll('.omx-bot-onboard-actions button')].find(el => el.textContent.trim() === '跳过')
  assert.ok(skipBtn)
  await React.act(async () => { skipBtn.click() })
  assert.equal(doc.querySelector('.omx-bots-tree-stack')?.getAttribute('data-omnimux-bots-hidden'), 'true')
  const restoreBtn = [...doc.querySelectorAll('.omx-bots-hidden-fallback button')].find(el => el.textContent.trim() === '开启 Bots 栏')
  assert.ok(restoreBtn)
  await React.act(async () => { restoreBtn.click() })
  assert.equal(doc.querySelector('.omx-bots-tree-stack')?.getAttribute('data-omnimux-bots-hidden'), 'false')

  // 2. Populated state: collapse-all/expand-all, Bot & Group inline rename, options menu, filter hint, drag-reorder undo
  const now = Date.now()
  const populated = {
    phase: 'ready',
    bots: [
      {
        id: 'b-main', name: '主 Bot', role: '统筹', color: 'orange', sectionId: 'sec-test', sessionId: 's-main',
        tasks: [
          { id: 't-run', title: '进行中任务', sessionId: 's-run', status: 'running' },
          { id: 't-done', title: '已完成任务', sessionId: 's-done', status: 'done' },
        ],
      },
      { id: 'b-idle', name: '视觉制作', role: '视觉', color: 'blue', sectionId: 'sec-test', sessionId: 's-idle', tasks: [] },
      { id: 'b-wait', name: '社媒研究员', role: '研究', color: 'green', sectionId: 'sec-test', sessionId: 's-wait', tasks: [] },
    ],
    mainBotIds: ['b-main'],
    sections: [{ id: 'sec-test', name: '测试', color: 'blue', order: 0 }],
    rooms: [{ id: 'r-social', name: '社媒运营团队', sectionId: 'sec-test', members: ['b-main', 'b-wait'] }],
    roomRows: [{ id: 'r-social', lastRow: { ts: now - 3600_000, text: '同步排期' } }],
    privateArchives: [],
    approvals: [{ id: 'ap-1', botId: 'b-wait', sessionId: 's-wait', toolName: 'bash', reason: '审批' }],
    pausedWorks: [],
    waiting: {},
    botActivity: {
      'b-main': { lastActivityAt: now - 60_000, runningTaskCount: 1 },
      'b-idle': { lastActivityAt: now - 86_400_000 },
      'b-wait': { lastActivityAt: now - 120_000, pendingApprovalCount: 1 },
    },
  }
  await renderTree(populated)

  // Collapse all -> Expand all
  const collapseAllBtn = doc.querySelector('[data-omx-collapse-all="true"]')
  assert.ok(collapseAllBtn)
  await React.act(async () => { collapseAllBtn.click() })
  assert.equal(collapseAllBtn.getAttribute('aria-label'), '全部展开')
  assert.equal([...doc.querySelectorAll('.omx-bot-children')].filter(el => !el.parentElement.hasAttribute('hidden')).length, 0)
  await React.act(async () => { collapseAllBtn.click() })
  assert.equal(collapseAllBtn.getAttribute('aria-label'), '全部折叠')
  assert.equal([...doc.querySelectorAll('.omx-bot-children')].filter(el => !el.parentElement.hasAttribute('hidden')).length, 3)

  // Bot right-click inline rename commits updateBot and suppresses hover card
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
  const waitLine = doc.querySelector('.omx-bot-line button[data-bot-id="b-wait"]').closest('.omx-bot-line')
  await React.act(async () => {
    waitLine.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 80 }))
  })
  const firstMenuItem = doc.querySelector('.omx-bot-context-menu [role="menuitem"]')
  assert.match(firstMenuItem.textContent, /重命名/)
  await React.act(async () => { firstMenuItem.click() })
  const findInlineRename = () => doc.querySelector('input.omx-bot-inline-rename-input, .omx-bot-inline-rename-input input')
  const renameInput = findInlineRename()
  assert.ok(renameInput)
  assert.equal(doc.querySelector('.omx-bot-hover-popover'), null)
  assert.equal(waitLine.getAttribute('draggable'), 'false')
  await React.act(async () => {
    setter.call(renameInput, '竞品研究员')
    renameInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    renameInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  assert.ok(calls.some(c => c.action === 'updateBot' && c.botId === 'b-wait' && c.name === '竞品研究员'))

  // Group F2 inline rename Escape cancels without calling updateGroup; Enter commits
  const groupBtn = doc.querySelector('button[data-row-kind="group"][data-room-id="r-social"]')
  await React.act(async () => {
    groupBtn.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F2', bubbles: true }))
  })
  const grpInput = findInlineRename()
  assert.ok(grpInput)
  await React.act(async () => {
    setter.call(grpInput, '取消的群名')
    grpInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    grpInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  assert.equal(groupRenames.length, 0)

  const groupBtnAgain = doc.querySelector('button[data-row-kind="group"][data-room-id="r-social"]')
  await React.act(async () => {
    groupBtnAgain.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F2', bubbles: true }))
  })
  const grpInput2 = findInlineRename()
  await React.act(async () => {
    setter.call(grpInput2, '核心运营群')
    grpInput2.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    grpInput2.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  assert.deepEqual(groupRenames, [{ roomId: 'r-social', patch: { name: '核心运营群' } }])

  // Options menu stays open when toggling filters, hides idle bot and done task
  const optionsToggle = doc.querySelector('[data-omx-options-toggle="true"]')
  await React.act(async () => { optionsToggle.click() })
  const optionsMenu = doc.querySelector('.omx-bot-options-menu')
  assert.ok(optionsMenu)
  const hideIdleBtn = [...optionsMenu.querySelectorAll('[role="menuitemcheckbox"]')].find(el => el.textContent.includes('隐藏空闲 Bot'))
  await React.act(async () => { hideIdleBtn.click() })
  assert.ok(doc.querySelector('.omx-bot-options-menu'), 'options menu stays open on filter toggle')
  assert.equal(doc.querySelector('button[data-bot-id="b-idle"]'), null)
  assert.match(doc.querySelector('.omx-bot-filter-hint')?.textContent ?? '', /已隐藏 1 个 Bot/)

  const hideTasksBtn = [...doc.querySelectorAll('.omx-bot-options-menu [role="menuitemcheckbox"]')].find(el => el.textContent.includes('隐藏已结束任务'))
  await React.act(async () => { hideTasksBtn.click() })
  const taskNames = () => [...doc.querySelectorAll('.omx-bot-children .omx-bot-session .omx-bot-row-name')].map(el => el.textContent)
  assert.equal(taskNames().includes('已完成任务'), false)
  assert.equal(taskNames().includes('进行中任务'), true)

  const clearBtn = [...doc.querySelectorAll('.omx-bot-options-menu [role="menuitem"]')].find(el => el.textContent.includes('清除筛选'))
  await React.act(async () => { clearBtn.click() })
  assert.ok(doc.querySelector('button[data-bot-id="b-idle"]'))

  // Drag-reorder out of smart sort switches to manual and Undo restores smart sort order
  const srcLine = doc.querySelector('button[data-bot-id="b-idle"]').closest('.omx-bot-line')
  const dstWrap = doc.querySelector('.omx-bot-row-wrap[data-bot-id="b-wait"]')
  const dt = { data: {}, setData(k, v) { this.data[k] = v }, getData(k) { return this.data[k] || '' }, effectAllowed: '', dropEffect: '' }
  const makeDrag = (type, init = {}) => {
    const ev = new dom.window.Event(type, { bubbles: true, cancelable: true })
    ev.dataTransfer = dt
    ev.clientY = init.clientY ?? 0
    return ev
  }
  await React.act(async () => {
    srcLine.dispatchEvent(makeDrag('dragstart'))
    dstWrap.dispatchEvent(makeDrag('dragover', { clientY: 0 }))
    dstWrap.dispatchEvent(makeDrag('drop', { clientY: 0 }))
    srcLine.dispatchEvent(makeDrag('dragend'))
  })
  assert.equal(doc.querySelector('.omx-bot-row-wrap')?.getAttribute('data-bot-id'), 'b-idle')
  const undoBtn = doc.querySelector('.omx-bot-toast-action')
  assert.ok(undoBtn)
  assert.match(doc.querySelector('.omx-bot-toast')?.textContent ?? '', /已切换为手动排序/)
  await React.act(async () => { undoBtn.click() })
  assert.equal(doc.querySelector('.omx-bot-row-wrap')?.getAttribute('data-bot-id'), 'b-wait')
})
