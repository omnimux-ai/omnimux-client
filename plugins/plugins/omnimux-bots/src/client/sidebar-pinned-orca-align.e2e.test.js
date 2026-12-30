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
import { BOT_SIDEBAR_PINS_STORAGE_KEY } from './sidebar-pins.js'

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
        export { BotAvatarPopover } from './BotAvatarPopover.jsx'
        export { BotInspector } from './inspector.jsx'
        export { SectionFormModal } from './commands.jsx'
        export { BOT_COLOR_KEYS, resolveBotColorLabel } from './a11y-helpers.js'
        export { DEFAULT_BOT_COLORS } from '../protocol.js'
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

function makeDragDataTransfer() {
  const store = new Map()
  return {
    effectAllowed: 'move',
    dropEffect: 'move',
    setData(type, val) { store.set(type, String(val)) },
    getData(type) { return store.get(type) ?? '' },
  }
}

function setInputValue(win, input, value) {
  const desc = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')
  desc.set.call(input, value)
  input.dispatchEvent(new win.Event('input', { bubbles: true }))
}

function makeRenderTree(React, root, mod, tr, calls) {
  return (snap, opts = {}) => React.act(async () => {
    root.render(React.createElement(mod.BotTree, {
      t: tr,
      wide: true,
      expandSidebar() {},
      useBots: fn => fn(snap),
      useSessions: fn => fn({ ids: opts.selected ? [opts.selected] : [], byId: opts.selected ? { [opts.selected]: { retainedBy: { mainView: 1 } } } : {} }),
      useWorkspaces: fn => fn({ items: [{ workspaceId: 'ws-1', title: 'Workspace' }] }),
      useSessionStatus: fn => fn(opts.statuses ?? new Map()),
      run: async payload => { calls.push(payload); return { ok: true } },
      refresh() {},
      openSession() {},
      openRoom() {},
      createGroup: async () => ({}),
      updateGroup: async (roomId, patch) => ({ id: roomId, ...patch }),
    }))
  })
}

test('Orca pinned sidebar: legacy seed once, bot/group/folder pinning, dedup, auto-unfold, Alt+Arrow reorder, and aria-live', async t => {
  const { dom, React, root, mod } = mountSidebar(t)
  const doc = dom.window.document
  const tr = makeTranslator(mod.zh)
  const calls = []
  const renderTree = makeRenderTree(React, root, mod, tr, calls)

  const snap = {
    phase: 'ready',
    bots: [
      { id: 'b-legacy', name: '主控', color: 'orange', sectionId: 'sec-team', sessionId: 's-legacy', pinned: true, tasks: [] },
      { id: 'b-worker', name: '文案', color: 'blue', sectionId: 'sec-team', sessionId: 's-worker', tasks: [] },
      { id: 'b-loose', name: '游离助手', color: 'green', sessionId: 's-loose', tasks: [] },
    ],
    mainBotIds: ['b-legacy'],
    sections: [{ id: 'sec-team', name: '内容团队', color: 'blue', order: 0, collapsed: false }],
    rooms: [{ id: 'r-team', name: '协作群', sectionId: 'sec-team', members: ['b-legacy', 'b-worker'] }],
    roomRows: [],
    privateArchives: [],
    approvals: [{ id: 'ap-1', botId: 'b-legacy', sessionId: 's-legacy', toolName: 'bash', reason: '审批' }],
    pausedWorks: [],
    waiting: {},
    botActivity: {},
  }

  // First mount with absent localStorage seeds legacy bot.pinned once and persists it.
  assert.equal(dom.window.localStorage.getItem(BOT_SIDEBAR_PINS_STORAGE_KEY), null)
  await renderTree(snap)
  assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(BOT_SIDEBAR_PINS_STORAGE_KEY)), {
    keys: ['bot:b-legacy'],
    folded: false,
  })
  assert.ok(doc.querySelector('[data-bot-pins-header="true"]'))
  assert.ok(doc.querySelector('.omx-bot-pinned-gap'))
  assert.equal(doc.querySelectorAll('button[data-row-kind="bot"][data-bot-id="b-legacy"]').length, 1, 'pinned member must appear once')
  assert.equal(doc.body.textContent.includes('其他置顶'), false, 'must not render legacy Also pinned row')
  assert.equal(doc.querySelector('.omx-bot-ungrouped-label'), null, 'must not render permanent ungrouped label')

  // Unpin via context menu -> persists empty list, mirrors setFlags, announces, never bounces back on re-render.
  const legacyLine = doc.querySelector('[data-bot-id="b-legacy"] .omx-bot-line')
  await React.act(async () => {
    legacyLine.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }))
  })
  await React.act(async () => {
    ;[...doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.includes('取消置顶')).click()
  })
  assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(BOT_SIDEBAR_PINS_STORAGE_KEY)), {
    keys: [],
    folded: false,
  })
  assert.ok(calls.some(c => c.action === 'setFlags' && c.botId === 'b-legacy' && c.pinned === false))
  assert.match(doc.querySelector('.omx-bot-sr-only')?.textContent ?? '', /已取消置顶 主控/)
  await renderTree({ ...snap })
  assert.equal(doc.querySelector('[data-bot-pins-header="true"]'), null, 'unpinned legacy bot must not re-seed')

  // Pin when list is folded & empty -> auto-unfolds Pinned header.
  dom.window.localStorage.setItem(BOT_SIDEBAR_PINS_STORAGE_KEY, JSON.stringify({ keys: [], folded: true }))
  await React.act(async () => {
    dom.window.dispatchEvent(new dom.window.Event('storage'))
  })
  await renderTree({ ...snap })
  const bLegacyLine = doc.querySelector('[data-bot-id="b-legacy"] .omx-bot-line')
  await React.act(async () => {
    bLegacyLine.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }))
  })
  await React.act(async () => {
    ;[...doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.includes('置顶')).click()
  })
  assert.equal(JSON.parse(dom.window.localStorage.getItem(BOT_SIDEBAR_PINS_STORAGE_KEY)).folded, false)
  assert.match(doc.querySelector('.omx-bot-sr-only')?.textContent ?? '', /已置顶 主控/)
  assert.equal(doc.activeElement?.getAttribute('data-focus-key'), 'bot:b-legacy', 'pinning must restore focus to moved row')

  // Pin group chat and folder card via context menu / folder ellipsis button.
  const roomLine = doc.querySelector('[data-room-id="r-team"] .omx-group-line')
  await React.act(async () => {
    roomLine.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 120 }))
  })
  await React.act(async () => {
    ;[...doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.includes('置顶')).click()
  })

  const folderMore = doc.querySelector('[data-folder-more="sec-team"]')
  await React.act(async () => { folderMore.click() })
  await React.act(async () => {
    ;[...doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.includes('置顶')).click()
  })

  const savedPins = JSON.parse(dom.window.localStorage.getItem(BOT_SIDEBAR_PINS_STORAGE_KEY))
  assert.deepEqual(savedPins.keys, ['bot:b-legacy', 'group:r-team', 'section:sec-team'])
  assert.equal(doc.querySelectorAll('button[data-focus-key="bot:b-legacy"]').length, 1)
  assert.equal(doc.querySelectorAll('button[data-focus-key="group:r-team"]').length, 1)
  assert.equal(doc.querySelectorAll('[data-bot-folder="sec-team"]').length, 1)

  // Keyboard Alt+ArrowUp on pinned group reorders pins, restores focus, and updates aria-live.
  const groupBtn = doc.querySelector('button[data-focus-key="group:r-team"]')
  groupBtn.focus()
  await React.act(async () => {
    groupBtn.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }))
  })
  assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(BOT_SIDEBAR_PINS_STORAGE_KEY)).keys, [
    'group:r-team',
    'bot:b-legacy',
    'section:sec-team',
  ])
  assert.equal(doc.activeElement?.getAttribute('data-focus-key'), 'group:r-team')
  assert.match(doc.querySelector('.omx-bot-sr-only')?.textContent ?? '', /协作群，第 1 \/ 3 项/)

  // Folding Pinned shows listed count + aggregated pending badge; clicking badge opens AttentionInbox.
  const pinsToggle = doc.querySelector('.omx-bot-pins-toggle')
  await React.act(async () => { pinsToggle.click() })
  assert.equal(doc.querySelector('.omx-bot-pins-count')?.textContent?.trim(), '3')
  const urgentBtn = doc.querySelector('[data-pins-urgent]')
  assert.equal(urgentBtn?.textContent?.trim(), '1')
  await React.act(async () => { urgentBtn.click() })
  assert.ok(doc.body.querySelector('.omx-attention-popover'))
})

test('Orca folder card counts, SectionMembersModal delta, atomic create+move, and hideIdleBots immunity', async t => {
  const { dom, React, root, mod } = mountSidebar(t)
  const doc = dom.window.document
  const tr = makeTranslator(mod.zh)
  const calls = []
  const renderTree = makeRenderTree(React, root, mod, tr, calls)

  dom.window.localStorage.setItem(BOT_SIDEBAR_PINS_STORAGE_KEY, JSON.stringify({ keys: ['bot:b-pin-idle'], folded: false }))
  const snap = {
    phase: 'ready',
    bots: [
      { id: 'b-pin-idle', name: '置顶空闲', color: 'blue', sectionId: 'sec-bots', sessionId: 's-pi', tasks: [] },
      { id: 'b-b2', name: '成员二', color: 'green', sectionId: 'sec-bots', sessionId: 's-b2', tasks: [] },
      { id: 'b-mix', name: '混组成员', color: 'orange', sectionId: 'sec-mix', sessionId: 's-m', tasks: [] },
      { id: 'b-run', name: '运行中', color: 'violet', sessionId: 's-r', tasks: [] },
    ],
    mainBotIds: [],
    sections: [
      { id: 'sec-bots', name: '纯 Bot 组', color: 'blue', order: 0, collapsed: false },
      { id: 'sec-mix', name: '混合组', color: 'green', order: 1, collapsed: false },
    ],
    rooms: [{ id: 'r-mix', name: '混合群', sectionId: 'sec-mix', members: ['b-mix', 'b-run'] }],
    roomRows: [],
    privateArchives: [],
    approvals: [],
    pausedWorks: [],
    waiting: {},
    botActivity: {
      'b-run': { runningTaskCount: 1, lastActivityAt: Date.now() },
    },
  }

  await renderTree(snap)

  // Bots-only folder counts ALL members including separately pinned b-pin-idle; mixed folder uses 项.
  const botsFolderSub = doc.querySelector('[data-bot-folder="sec-bots"] .omx-bot-row-sub')?.textContent
  const mixFolderSub = doc.querySelector('[data-bot-folder="sec-mix"] .omx-bot-row-sub')?.textContent
  assert.equal(botsFolderSub, '2 个 Bot')
  assert.equal(mixFolderSub, '2 项')

  // SectionMembersModal uses open-time baseline so concurrent external additions are not silently removed.
  await React.act(async () => { doc.querySelector('[data-folder-more="sec-bots"]').click() })
  await React.act(async () => {
    ;[...doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.includes('添加 Bot 或群聊')).click()
  })
  const membersDialog = doc.body.querySelector('[role="dialog"]')
  assert.ok(membersDialog)
  await renderTree({
    ...snap,
    bots: snap.bots.map(b => (b.id === 'b-mix' ? { ...b, sectionId: 'sec-bots' } : b)),
  })
  const checkboxes = [...membersDialog.querySelectorAll('input[type="checkbox"]')]
  const runRow = [...membersDialog.querySelectorAll('.omx-bot-member-check-row')].find(el => el.textContent.includes('运行中'))
  const b2Row = [...membersDialog.querySelectorAll('.omx-bot-member-check-row')].find(el => el.textContent.includes('成员二'))
  assert.ok(checkboxes.length >= 4 && runRow && b2Row)
  await React.act(async () => {
    runRow.querySelector('input').click()
    b2Row.querySelector('input').click()
  })
  await React.act(async () => {
    ;[...membersDialog.querySelectorAll('button')].find(el => el.textContent.trim() === '保存').click()
  })
  const deltaCall = calls.find(c => c.action === 'saveSection' && c.id === 'sec-bots')
  assert.deepEqual(deltaCall, { action: 'saveSection', id: 'sec-bots', add: ['b-run'], remove: ['b-b2'] })

  // Loose bot submenu omits 移出分组; Move -> New section atomically submits items: [botId].
  const runLine = doc.querySelector('[data-bot-id="b-run"] .omx-bot-line')
  await React.act(async () => {
    runLine.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 160 }))
  })
  const moveItem = [...doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.includes('移至分组'))
  await React.act(async () => { moveItem.click() })
  const submenu = doc.body.querySelector('.omx-bot-context-submenu')
  assert.equal(submenu.textContent.includes('移出分组'), false, 'ungrouped bot must not show Remove from folder')
  await React.act(async () => {
    ;[...submenu.querySelectorAll('[role="menuitem"]')].find(el => el.textContent.includes('新建分组')).click()
  })
  const createSecDialog = doc.body.querySelector('[role="dialog"]')
  const nameInput = createSecDialog.querySelector('input')
  await React.act(async () => { setInputValue(dom.window, nameInput, '新原子组') })
  await React.act(async () => {
    ;[...createSecDialog.querySelectorAll('button')].find(el => el.textContent.trim() === '新建分组').click()
  })
  assert.deepEqual(calls.at(-1), { action: 'saveSection', name: '新原子组', color: null, items: ['b-run'] })

  // hideIdleBots keeps individually pinned idle Bot visible and retains filtered-empty folder card.
  await React.act(async () => { doc.querySelector('[data-omx-options-toggle="true"]').click() })
  const hideIdle = [...doc.body.querySelectorAll('.omx-bot-options-menu [role="menuitemcheckbox"]')].find(el => el.textContent.includes('隐藏空闲 Bot'))
  await React.act(async () => { hideIdle.click() })
  assert.ok(doc.querySelector('button[data-focus-key="bot:b-pin-idle"]'), 'individually pinned idle bot must survive hideIdleBots')
  assert.ok(doc.querySelector('[data-bot-folder="sec-bots"]'), 'filtered-empty folder must keep its card')
  assert.match(doc.querySelector('.omx-bot-folder-empty-hint')?.textContent ?? '', /当前筛选条件下无匹配 Bot/)
})

test('Orca drag boundaries: temporary no-folder tray, header drop, pinned-folder filing, and pinned-row rejection', async t => {
  const { dom, React, root, mod } = mountSidebar(t)
  const doc = dom.window.document
  const tr = makeTranslator(mod.zh)
  const calls = []
  const renderTree = makeRenderTree(React, root, mod, tr, calls)

  dom.window.localStorage.setItem(BOT_SIDEBAR_PINS_STORAGE_KEY, JSON.stringify({ keys: ['bot:b-pin', 'section:sec-pin'], folded: false }))
  const snap = {
    phase: 'ready',
    bots: [
      { id: 'b-pin', name: '已置顶', color: 'orange', sessionId: 's-pin', tasks: [] },
      { id: 'b-grouped', name: '组内项', color: 'blue', sectionId: 'sec-a', sessionId: 's-g', tasks: [] },
      { id: 'b-loose', name: '游离项', color: 'green', sessionId: 's-l', tasks: [] },
    ],
    mainBotIds: [],
    sections: [
      { id: 'sec-pin', name: '置顶分组', color: 'violet', order: 0, collapsed: false },
      { id: 'sec-a', name: '普通分组', color: 'blue', order: 1, collapsed: false },
    ],
    rooms: [],
    roomRows: [],
    privateArchives: [],
    approvals: [],
    pausedWorks: [],
    waiting: {},
    botActivity: {},
  }
  await renderTree(snap)

  const makeDrag = (type, dt, clientY = 0) => {
    const ev = new dom.window.Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(ev, 'dataTransfer', { value: dt })
    Object.defineProperty(ev, 'clientY', { value: clientY })
    return ev
  }

  // Dragging ungrouped bot does NOT show no-folder tray.
  const looseLine = doc.querySelector('[data-bot-id="b-loose"] .omx-bot-line')
  const dtLoose = makeDragDataTransfer()
  await React.act(async () => { looseLine.dispatchEvent(makeDrag('dragstart', dtLoose)) })
  assert.equal(doc.querySelector('[data-bot-no-folder="true"]'), null)

  // Dragging unpinned loose bot beside pinned non-folder row is rejected with no IPC.
  const pinWrap = doc.querySelector('.omx-bot-row-wrap[data-bot-id="b-pin"]')
  await React.act(async () => { pinWrap.dispatchEvent(makeDrag('dragover', dtLoose)) })
  assert.equal(pinWrap.getAttribute('data-drop-rejected'), 'true')
  const beforeRejected = calls.length
  await React.act(async () => { pinWrap.dispatchEvent(makeDrag('drop', dtLoose)) })
  assert.equal(calls.length, beforeRejected)

  // Dragging unpinned bot onto pinned folder files it into sec-pin without switching sort.
  const pinFolder = doc.querySelector('[data-bot-folder="sec-pin"]')
  const dtFile = makeDragDataTransfer()
  await React.act(async () => {
    looseLine.dispatchEvent(makeDrag('dragstart', dtFile))
    pinFolder.dispatchEvent(makeDrag('dragover', dtFile))
    pinFolder.dispatchEvent(makeDrag('drop', dtFile))
  })
  assert.deepEqual(calls.at(-1), { action: 'setFlags', botId: 'b-loose', sectionId: 'sec-pin' })
  assert.equal(doc.querySelector('.omx-bot-toast'), null)

  // Dragging grouped bot shows sticky bottom no-folder tray and dropping unfiles it while keeping sort.
  const groupedLine = doc.querySelector('[data-bot-id="b-grouped"] .omx-bot-line')
  const dtGrouped = makeDragDataTransfer()
  await React.act(async () => { groupedLine.dispatchEvent(makeDrag('dragstart', dtGrouped)) })
  const tray = doc.querySelector('[data-bot-no-folder="true"]')
  assert.ok(tray)
  await React.act(async () => {
    tray.dispatchEvent(makeDrag('dragover', dtGrouped))
    tray.dispatchEvent(makeDrag('drop', dtGrouped))
  })
  assert.deepEqual(calls.at(-1), { action: 'setFlags', botId: 'b-grouped', sectionId: null })
  assert.equal(doc.querySelector('[data-bot-no-folder="true"]'), null)
  assert.equal(doc.querySelector('.omx-bot-toast'), null)

  // Dragging grouped bot onto top Bots header also unfiles it.
  const header = doc.querySelector('[data-sidebar-section-header="bots"]')
  const dtHeader = makeDragDataTransfer()
  await React.act(async () => {
    groupedLine.dispatchEvent(makeDrag('dragstart', dtHeader))
    header.dispatchEvent(makeDrag('dragover', dtHeader))
    header.dispatchEvent(makeDrag('drop', dtHeader))
  })
  assert.deepEqual(calls.at(-1), { action: 'setFlags', botId: 'b-grouped', sectionId: null })

  // Dragging pinned row onto another pinned row reorders pins without switching sort.
  const pinLine = doc.querySelector('[data-bot-id="b-pin"] .omx-bot-line')
  const dtPin = makeDragDataTransfer()
  await React.act(async () => {
    pinLine.dispatchEvent(makeDrag('dragstart', dtPin))
    pinFolder.getBoundingClientRect = () => ({ top: 100, bottom: 154, height: 54, left: 0, right: 260, width: 260 })
    pinFolder.dispatchEvent(makeDrag('dragover', dtPin, 150))
    pinFolder.dispatchEvent(makeDrag('drop', dtPin, 150))
  })
  assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(BOT_SIDEBAR_PINS_STORAGE_KEY)).keys, [
    'section:sec-pin',
    'bot:b-pin',
  ])
  assert.equal(doc.querySelector('.omx-bot-toast'), null)
})

test('real Chromium: pinned rows, 54px folder cards, 12px member indent, contrast, and L2 popovers', async t => {
  const { dom, React, root, mod } = mountSidebar(t)
  const tr = makeTranslator(mod.zh)
  const calls = []
  const renderTree = makeRenderTree(React, root, mod, tr, calls)
  const now = Date.now()
  dom.window.localStorage.setItem(BOT_SIDEBAR_PINS_STORAGE_KEY, JSON.stringify({ keys: ['bot:b-pin'], folded: false }))

  await renderTree({
    phase: 'ready',
    bots: [
      { id: 'b-pin', name: '置顶主控', role: '统筹', color: 'orange', sectionId: 'sec-blue', sessionId: 's-pin', tasks: [] },
      { id: 'b-in', name: '组内成员', role: '执行', color: 'green', sectionId: 'sec-blue', sessionId: 's-in', tasks: [] },
      { id: 'b-loose', name: '游离助手', role: '辅助', color: 'blue', sessionId: 's-loose', tasks: [] },
    ],
    mainBotIds: ['b-pin'],
    sections: [
      { id: 'sec-blue', name: '测试分组', color: 'blue', order: 0, collapsed: false },
      { id: 'sec-plain', name: '普通分组', order: 1, collapsed: true },
    ],
    rooms: [],
    roomRows: [],
    privateArchives: [],
    approvals: [],
    pausedWorks: [],
    waiting: {},
    botActivity: {
      'b-pin': { lastMessagePreview: '已整理最新清单', lastActivityAt: now - 3600_000 },
      'b-in': { lastMessagePreview: '等待下一步指示', lastActivityAt: now - 7200_000 },
      'b-loose': { lastMessagePreview: '随时待命', lastActivityAt: now - 10_800_000 },
    },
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
      --dsw-alias-bg-layer-2: rgb(255, 255, 255);
      --dsw-alias-bg-module-platform: rgb(245, 246, 247);
      --dsw-specific-menu: rgba(248, 249, 250, 0.94);
      --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
      --dsw-alias-border-l1: rgba(0, 0, 0, 0.04);
      --dsw-alias-border-l2: rgba(0, 0, 0, 0.10);
      --dsw-alias-border-l3: rgba(0, 0, 0, 0.12);
      --dsw-alias-label-primary: rgb(15, 17, 21);
      --dsw-alias-label-secondary: rgb(78, 84, 95);
      --dsw-alias-label-tertiary: rgb(129, 133, 140);
      --dsw-alias-state-warn-primary: rgb(217, 119, 6);
    }
    body[data-ds-dark-theme="true"] {
      --dsw-alias-bg-base: rgb(21, 21, 23);
      --dsw-specific-sidebar-fill: rgb(27, 27, 28);
      --dsw-alias-card-fill: rgb(33, 33, 35);
      --dsw-alias-bg-layer-2: rgb(44, 44, 46);
      --dsw-alias-bg-module-platform: rgb(53, 54, 56);
      --dsw-specific-menu: rgba(48, 49, 54, 0.94);
      --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
      --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
      --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
      --dsw-alias-border-l3: rgba(255, 255, 255, 0.16);
      --dsw-alias-label-primary: rgb(249, 250, 251);
      --dsw-alias-label-secondary: rgb(207, 211, 214);
      --dsw-alias-label-tertiary: rgb(173, 178, 184);
    }
    .probe-sidebar { width: 260px; height: 560px; display: flex; flex-direction: column; background: var(--dsw-specific-sidebar-fill); }
    ${badgeCss}
    ${buttonCss}
    ${stylesCss}
  `

  const res = runStyleDomProbe({
    name: 'bots-pinned-orca-align',
    styles: probeCss,
    viewportWidth: 1024,
    viewportHeight: 720,
    html: `
      <div class="probe-sidebar" id="probe-sidebar">${markup}</div>
      <div class="omx-bot-context-menu" id="probe-ctx"></div>
      <div class="omx-bot-context-submenu" id="probe-sub"></div>
      <div class="omx-bot-options-menu" id="probe-opts"></div>
      <div class="omx-bot-create-menu" id="probe-create"></div>
    `,
    measure: () => {
      const parseColor = str => {
        const s = String(str || '').trim()
        if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
        const mRgb = s.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i)
        if (mRgb) return { r: Number(mRgb[1]), g: Number(mRgb[2]), b: Number(mRgb[3]), a: mRgb[4] === undefined ? 1 : Number(mRgb[4]) }
        const mSrgb = s.match(/^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/i)
        if (mSrgb) return { r: Number(mSrgb[1]) * 255, g: Number(mSrgb[2]) * 255, b: Number(mSrgb[3]) * 255, a: mSrgb[4] === undefined ? 1 : Number(mSrgb[4]) }
        return null
      }
      const lum = ({ r, g, b }) => {
        const ch = v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4) }
        return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)
      }
      const contrast = (c1, c2) => (Math.max(lum(c1), lum(c2)) + 0.05) / (Math.min(lum(c1), lum(c2)) + 0.05)

      const run = (dark, width) => {
        if (dark) document.body.setAttribute('data-ds-dark-theme', 'true')
        else document.body.removeAttribute('data-ds-dark-theme')
        const sidebar = document.getElementById('probe-sidebar')
        sidebar.style.width = `${width}px`
        const bg = parseColor(getComputedStyle(sidebar).backgroundColor)
        const tree = sidebar.querySelector('.omx-bots-tree')
        const pinBtn = sidebar.querySelector('button[data-focus-key="bot:b-pin"]')
        const pinHeader = sidebar.querySelector('.omx-bot-pins-toggle')
        const folderBlock = sidebar.querySelector('[data-bot-folder="sec-blue"]')
        const folderToggle = folderBlock.querySelector('.omx-bot-folder-toggle')
        const folderTile = folderBlock.querySelector('.omx-bot-folder-icon-tile')
        const looseTile = sidebar.querySelector('button[data-focus-key="bot:b-loose"] .omx-bot-avatar-tile')
        const memberWrap = sidebar.querySelector('.omx-bot-folder-member')
        const minFont = Math.min(...[...tree.querySelectorAll('*')].map(el => parseFloat(getComputedStyle(el).fontSize)).filter(n => n > 0))
        const popIds = ['probe-ctx', 'probe-sub', 'probe-opts', 'probe-create']
        const pops = popIds.map(id => {
          const cs = getComputedStyle(document.getElementById(id))
          return { id, backdrop: cs.backdropFilter || 'none', alpha: parseColor(cs.backgroundColor)?.a ?? -1 }
        })
        return {
          overflowX: tree.scrollWidth > tree.clientWidth + 0.5,
          pinRowBgAlpha: parseColor(getComputedStyle(pinBtn).backgroundColor)?.a ?? -1,
          folderBlockBgAlpha: parseColor(getComputedStyle(folderBlock).backgroundColor)?.a ?? -1,
          folderToggleBgAlpha: parseColor(getComputedStyle(folderToggle).backgroundColor)?.a ?? -1,
          folderTileTintAlpha: parseColor(getComputedStyle(folderTile).backgroundColor)?.a ?? -1,
          folderLooseLeftDelta: Math.abs(folderTile.getBoundingClientRect().left - looseTile.getBoundingClientRect().left),
          memberPadLeft: parseFloat(getComputedStyle(memberWrap).paddingLeft),
          folderHeight: folderToggle.getBoundingClientRect().height,
          minFont,
          pinHeaderContrast: contrast(parseColor(getComputedStyle(pinHeader).color), bg),
          folderTitleContrast: contrast(parseColor(getComputedStyle(folderToggle.querySelector('.omx-bot-row-name')).color), bg),
          folderSubContrast: contrast(parseColor(getComputedStyle(folderToggle.querySelector('.omx-bot-row-sub')).color), bg),
          pops,
        }
      }
      return {
        dark260: run(true, 260),
        light260: run(false, 260),
        dark220: run(true, 220),
        light390: run(false, 358),
      }
    },
  })

  for (const [label, m] of Object.entries(res)) {
    assert.equal(m.overflowX, false, `${label}: horizontal overflow`)
    assert.equal(m.pinRowBgAlpha, 0, `${label}: pinned row resting background must be transparent`)
    assert.equal(m.folderBlockBgAlpha, 0, `${label}: folder block resting background must be transparent`)
    assert.equal(m.folderToggleBgAlpha, 0, `${label}: folder toggle resting background must be transparent`)
    assert.ok(m.folderTileTintAlpha > 0, `${label}: colored folder icon tile must show soft tint`)
    assert.ok(m.folderLooseLeftDelta <= 1.5, `${label}: folder tile/loose avatar left delta ${m.folderLooseLeftDelta}`)
    assert.equal(m.memberPadLeft, 12, `${label}: expanded folder member indent must be 12px`)
    assert.ok(m.folderHeight >= 54, `${label}: folder card height ${m.folderHeight} < 54px`)
    assert.ok(m.minFont >= 12, `${label}: min font ${m.minFont} < 12px`)
    assert.ok(m.pinHeaderContrast >= 4.5, `${label}: pin header contrast ${m.pinHeaderContrast.toFixed(2)}`)
    assert.ok(m.folderTitleContrast >= 4.5, `${label}: folder title contrast ${m.folderTitleContrast.toFixed(2)}`)
    assert.ok(m.folderSubContrast >= 4.5, `${label}: folder sub contrast ${m.folderSubContrast.toFixed(2)}`)
    for (const p of m.pops) {
      assert.equal(p.backdrop, 'none', `${label}: ${p.id} must not use backdrop-filter`)
      assert.ok(p.alpha >= 0.94, `${label}: ${p.id} alpha ${p.alpha} < 0.94`)
    }
  }
})

test('SectionFormModal polish: headless icon chrome, autofocus, create/rename, en locale, 40px non-overlapping swatches, and no-color slash (#1584)', async t => {
  const { dom, React, root, mod } = mountSidebar(t)
  const doc = dom.window.document
  const tr = makeTranslator(mod.zh)
  const calls = []
  const renderTree = makeRenderTree(React, root, mod, tr, calls)
  const baseSnap = {
    phase: 'ready',
    bots: [{ id: 'b-1', name: '助手', color: 'blue', sessionId: 's-1', tasks: [] }],
    mainBotIds: [],
    sections: [{ id: 'sec-1', name: '已有分组', color: 'orange', order: 0, collapsed: false }],
    rooms: [],
    roomRows: [],
    privateArchives: [],
    approvals: [],
    pausedWorks: [],
    waiting: {},
    botActivity: {},
  }
  await renderTree(baseSnap)

  // 1. Create mode (zh): icon chrome, borderless ghost close, autofocus on input, localized swatches, live label.
  await React.act(async () => { doc.querySelector('button[aria-label="新建"]').click() })
  await React.act(async () => { doc.body.querySelector('.omx-bot-create-menu [role="menuitem"][aria-label="新建分组"]').click() })

  const dlg = doc.body.querySelector('[role="dialog"].omx-bot-section-dialog')
  assert.ok(dlg, 'SectionFormModal must render with .omx-bot-section-dialog class')
  const createIconHtml = dlg.querySelector('h2 svg')?.innerHTML ?? ''
  assert.equal(dlg.querySelectorAll('h2 svg path').length, 2, 'create mode must render FolderPlusGlyph SVG')

  const closeBtn = dlg.querySelector('button[aria-label="关闭"]')
  assert.ok(closeBtn, 'SectionFormModal must expose accessible close button')
  assert.match(closeBtn.className, /dshUk-Button-ghost/, 'close button must use borderless ghost IconButton variant')

  const nameInput = dlg.querySelector('input[placeholder="例如 内容团队"]')
  assert.ok(nameInput, 'section name input must exist')
  assert.equal(nameInput.getAttribute('data-modal-autofocus'), '', 'section name input must declare data-modal-autofocus')
  assert.equal(doc.activeElement === nameInput, true, 'opening SectionFormModal must land focus on section name input')

  const swatches = [...dlg.querySelectorAll('.omx-bot-swatches .omx-bot-swatch')]
  assert.deepEqual(
    swatches.map(el => el.getAttribute('aria-label')),
    ['默认无色', '蓝色', '橙色', '绿色', '紫罗兰', '玫瑰'],
    'swatches must use localized Chinese aria-labels without raw English color keys',
  )
  assert.deepEqual(
    swatches.map(el => el.getAttribute('title')),
    ['默认无色', '蓝色', '橙色', '绿色', '紫罗兰', '玫瑰'],
    'swatches must expose localized title tooltips',
  )
  assert.equal(dlg.querySelector('.omx-bot-section-color-value')?.textContent, '默认无色')

  await React.act(async () => { swatches[1].click() })
  assert.equal(dlg.querySelector('.omx-bot-section-color-value')?.textContent, '蓝色')
  assert.equal(swatches[1].getAttribute('aria-pressed'), 'true')
  await React.act(async () => { closeBtn.click() })

  // 2. SidebarContextMenu none swatch + SectionFormModal rename mode (FolderLayersGlyph, pre-filled values, save label).
  const folderLine = doc.querySelector('[data-bot-folder="sec-1"] .omx-bot-section-head')
  await React.act(async () => {
    folderLine.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 120 }))
  })
  const ctxNoneSwatch = doc.body.querySelector('.omx-bot-context-menu .omx-bot-ctx-swatch[data-color="none"]')
  assert.ok(ctxNoneSwatch, 'context menu must render data-color="none" swatch')
  assert.equal(ctxNoneSwatch.getAttribute('aria-label'), '默认无色')
  assert.equal(ctxNoneSwatch.getAttribute('title'), '默认无色')
  await React.act(async () => {
    root.render(React.createElement(mod.SectionFormModal, {
      key: 'rename-zh',
      open: true,
      mode: 'rename',
      section: { id: 'sec-1', name: '已有分组', color: 'orange' },
      run: async () => ({}),
      t: tr,
      onClose: () => {},
      onSaved: () => {},
    }))
  })
  const renameDlg = doc.body.querySelector('[role="dialog"].omx-bot-section-dialog')
  assert.ok(renameDlg, 'rename mode must render .omx-bot-section-dialog')
  const renameIconHtml = renameDlg.querySelector('h2 svg')?.innerHTML ?? ''
  assert.ok(renameIconHtml && renameIconHtml !== createIconHtml, 'rename mode must render FolderLayersGlyph distinct from create mode FolderPlusGlyph')
  assert.equal(renameDlg.querySelector('input[placeholder="例如 内容团队"]')?.value, '已有分组')
  assert.equal(renameDlg.querySelector('.omx-bot-section-color-value')?.textContent, '橙色')
  assert.ok([...renameDlg.querySelectorAll('button')].some(b => b.textContent.trim() === '保存'))
  await React.act(async () => { renameDlg.querySelector('button[aria-label="关闭"]').click() })

  // 3. English locale renders clean English labels and tooltips.
  const enTr = makeTranslator(mod.en)
  await React.act(async () => {
    root.render(React.createElement(mod.SectionFormModal, {
      key: 'create-en',
      open: true,
      mode: 'create',
      run: async () => ({}),
      t: enTr,
      onClose: () => {},
      onSaved: () => {},
    }))
  })
  const enDlg = doc.body.querySelector('[role="dialog"].omx-bot-section-dialog')
  const enSwatches = [...enDlg.querySelectorAll('.omx-bot-swatches .omx-bot-swatch')]
  assert.deepEqual(enSwatches.map(el => el.getAttribute('aria-label')), ['No color', 'Blue', 'Orange', 'Green', 'Violet', 'Rose'])
  assert.deepEqual(enSwatches.map(el => el.getAttribute('title')), ['No color', 'Blue', 'Orange', 'Green', 'Violet', 'Rose'])
  assert.equal(enDlg.querySelector('.omx-bot-section-color-value')?.textContent, 'No color')

  // 4. CSS + Real Chromium geometry probe: 28px swatches, 40px non-overlapping hit target, slash ::before, no scrollbars/clipping, ring-gap scoping.
  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  assert.match(css, /\.omx-inset-group-card\s*\{[^}]*--omx-swatch-ring-gap:\s*var\(--dsw-alias-card-fill\)/s, 'inspector card must scope --omx-swatch-ring-gap to card fill')
  assert.match(css, /\.omx-avatar-popover\s*\{[^}]*--omx-swatch-ring-gap:\s*var\(--dsw-alias-bg-layer-2,\s*var\(--dsw-alias-bg-base\)\)/s, 'avatar popover must scope --omx-swatch-ring-gap to opaque layer 2 surface')
  assert.match(css, /button\.omx-bot-swatch\.omx-bot-swatch:hover:not\(:disabled\):not\(:active\)/, 'hover scale must yield to active press feedback')
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*button\.omx-bot-swatch\.omx-bot-swatch\s*\{\s*transition:\s*none;\s*\}\s*button\.omx-bot-swatch\.omx-bot-swatch:hover:not\(:disabled\):not\(:active\)\s*\{\s*transform:\s*none;/s, 'reduced-motion hover override must match specificity')

  const geo = runStyleDomProbe({
    name: 'bots-section-modal-polish',
    styles: `
      :root {
        --dsw-alias-bg-layer-2: rgb(44, 44, 46);
        --dsw-alias-card-fill: rgb(33, 33, 35);
        --dsw-specific-menu: rgba(48, 49, 54, 0.94);
        --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
        --dsw-alias-border-l3: rgba(255, 255, 255, 0.2);
        --dsw-alias-label-tertiary: rgb(173, 178, 184);
        --dsw-alias-state-business-primary: rgb(155, 150, 246);
        --omnimux-accent-ring: rgb(155, 150, 246);
      }
      ${css}
    `,
    viewportWidth: 640,
    viewportHeight: 480,
    html: `
      <div class="omx-bot-section-dialog" role="dialog" style="width:380px;background:#242427;overflow:hidden;border-radius:16px">
        <div class="omx-bot-form" style="padding:16px 24px">
          <div class="omx-bot-swatches" role="group">
            <button type="button" class="omx-bot-swatch" data-color="none" aria-pressed="true"></button>
            <button type="button" class="omx-bot-swatch" data-color="blue" aria-pressed="false"></button>
            <button type="button" class="omx-bot-swatch" data-color="orange" aria-pressed="false"></button>
          </div>
        </div>
      </div>
      <div class="omx-bot-ctx-colors">
        <button type="button" class="omx-bot-ctx-swatch" data-color="none" aria-pressed="true"></button>
      </div>
    `,
    measure: () => {
      const dlg = document.querySelector('.omx-bot-section-dialog')
      const wrap = dlg.querySelector('.omx-bot-swatches')
      const sws = [...wrap.querySelectorAll('.omx-bot-swatch')]
      const rects = sws.map(el => el.getBoundingClientRect())
      const afters = sws.map(el => {
        const r = el.getBoundingClientRect()
        const ecs = getComputedStyle(el)
        const bl = parseFloat(ecs.borderLeftWidth) || 0
        const br = parseFloat(ecs.borderRightWidth) || 0
        const bt = parseFloat(ecs.borderTopWidth) || 0
        const bb = parseFloat(ecs.borderBottomWidth) || 0
        const cs = getComputedStyle(el, '::after')
        const inset = parseFloat(cs.top)
        const l = r.left + bl + inset
        const ri = r.right - br - inset
        const t = r.top + bt + inset
        const b = r.bottom - bb - inset
        return { l, r: ri, t, b, w: ri - l, h: b - t }
      })
      const overlaps = []
      let prev = null
      for (const box of afters) {
        if (prev && prev.r > box.l + 0.01) overlaps.push({ prevRight: prev.r, nextLeft: box.l })
        prev = box
      }
      const wRect = wrap.getBoundingClientRect()
      const firstSwatch = sws.at(0)
      const firstRect = rects.at(0)
      const noneBefore = getComputedStyle(firstSwatch, '::before').content
      const ctxBefore = getComputedStyle(document.querySelector('.omx-bot-ctx-swatch[data-color="none"]'), '::before').content
      return {
        swatchSizes: rects.map(r => [Math.round(r.width), Math.round(r.height)]),
        hitSizes: afters.map(a => [Math.round(a.w), Math.round(a.h)]),
        overlaps,
        scrollV: wrap.scrollHeight > wrap.clientHeight + 1 || dlg.scrollHeight > dlg.clientHeight + 1,
        ringClipped: firstRect.top - 4 < wRect.top - 0.5 || firstRect.bottom + 4 > wRect.bottom + 0.5 || firstRect.left - 4 < wRect.left - 0.5 || firstRect.right + 4 > wRect.right + 0.5,
        noneBefore,
        ctxBefore,
        dlgBorderW: getComputedStyle(dlg).borderTopWidth,
      }
    },
  })
  assert.deepEqual(geo.swatchSizes, [[28, 28], [28, 28], [28, 28]])
  assert.deepEqual(geo.hitSizes, [[38, 38], [38, 38], [38, 38]])
  assert.deepEqual(geo.overlaps, [], 'adjacent 38px swatch hit targets must not overlap')
  assert.equal(geo.scrollV, false, 'swatches container and dialog must have zero vertical overflow')
  assert.equal(geo.ringClipped, false, 'selected swatch 4px ring must not clip inside swatches container')
  assert.notEqual(geo.noneBefore, 'none', 'modal none swatch must paint ::before diagonal slash')
  assert.notEqual(geo.ctxBefore, 'none', 'context menu none swatch must paint ::before diagonal slash')
  assert.equal(geo.dlgBorderW, '1px', 'SectionFormModal must render 1px outer border')
})

test('L2 context menu, submenu, and sibling popovers stay 100% opaque under translucent non-darwin --dsw-specific-menu (#1603)', () => {
  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  assert.equal(css.includes('--dsw-specific-menu'), false, 'styles.css must not reference translucent --dsw-specific-menu')
  assert.equal(/backdrop-filter/i.test(css), false, 'styles.css must not use backdrop-filter on L2 surfaces')

  const surfaceClasses = [
    'omx-bot-context-menu',
    'omx-bot-context-submenu',
    'omx-bot-options-menu',
    'omx-bot-create-menu',
    'omx-task-popover',
    'omx-mention-popover',
    'omx-mem-move-menu',
    'omx-attention-popover',
    'omx-waiting-popover',
    'omx-bot-hover-popover',
    'omx-bot-toast',
    'omx-perm-menu',
    'omx-room-members-popover',
    'omx-reply-picker-popover',
    'omx-bot-hero-avatar-badge',
    'omx-avatar-popover',
    'omx-agent-picker-popover',
    'omx-project-popover',
  ]

  const buttonCss = readFileSync(join(repoRoot, 'packages/dsh-ui-kit/src/button/Button.module.css'), 'utf8')
  const lightHoverMatch = css.match(
    /button\.omx-bot-ctx-item\.omx-bot-ctx-danger:hover:not\(:disabled\):not\(\[aria-disabled='true'\]\),\s*button\.omx-bot-ctx-item\.omx-bot-ctx-danger:focus-visible\s*\{([^}]+)\}/,
  )
  const darkHoverMatch = css.match(
    /body\[data-ds-dark-theme\]\s+button\.omx-bot-ctx-item\.omx-bot-ctx-danger:hover:not\(:disabled\):not\(\[aria-disabled='true'\]\),\s*body\[data-ds-dark-theme\]\s+button\.omx-bot-ctx-item\.omx-bot-ctx-danger:focus-visible\s*\{([^}]+)\}/,
  )
  const permHoverMatch = css.match(
    /button\.omx-perm-item\[data-danger='true'\]:not\(\[data-selected='true'\]\):hover:not\(:disabled\):not\(\[aria-disabled='true'\]\),\s*button\.omx-perm-item\[data-danger='true'\]:not\(\[data-selected='true'\]\):focus-visible\s*\{([^}]+)\}/,
  )
  assert.ok(lightHoverMatch, 'styles.css must define light hover/focus-visible rule for danger context menu item')
  assert.ok(darkHoverMatch, 'styles.css must define dark hover/focus-visible rule for danger context menu item')
  assert.ok(permHoverMatch, 'styles.css must define hover/focus-visible danger background for permission menu item')
  const probe = runStyleDomProbe({
    name: 'bots-l2-opaque-non-darwin',
    styles: `
      :root {
        --omnimux-motion-dur-fast: 0ms;
        --omnimux-motion-dur-press: 0ms;
        --dsw-specific-menu: rgba(252, 253, 254, 0.7);
        --dsw-alias-bg-layer-2: rgb(255, 255, 255);
        --dsw-alias-bg-base: rgb(255, 255, 255);
        --dsw-alias-border-l2: rgba(0, 0, 0, 0.1);
        --dsw-alias-label-primary: rgb(15, 17, 21);
        --dsw-alias-label-secondary: rgb(97, 102, 107);
        --dsw-alias-state-error-primary: rgb(236, 19, 19);
        --dsw-static-red-100: rgb(254, 226, 226);
        --dsw-static-red-900: rgb(87, 12, 12);
        --dsw-alias-interactive-bg-hover-danger: rgba(236, 19, 19, 0.05);
        --dsw-alias-state-business-primary: rgb(65, 118, 230);
        --omnimux-accent-ring: rgb(79, 70, 229);
        --omnimux-accent-container: rgba(79, 70, 229, 0.11);
        --omnimux-accent-on-container: rgb(67, 56, 202);
      }
      body[data-ds-dark-theme="true"] {
        --dsw-specific-menu: rgba(48, 49, 54, 0.64);
        --dsw-alias-bg-layer-2: rgb(44, 44, 46);
        --dsw-alias-bg-base: rgb(21, 21, 23);
        --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
        --dsw-alias-label-primary: rgb(249, 250, 251);
        --dsw-alias-label-secondary: rgb(207, 211, 214);
        --dsw-alias-state-error-primary: rgb(242, 90, 90);
        --dsw-alias-interactive-bg-hover-danger: rgba(242, 90, 90, 0.15);
        --dsw-alias-state-business-primary: rgb(122, 170, 255);
        --omnimux-accent-ring: rgb(155, 150, 246);
        --omnimux-accent-container: rgba(176, 178, 255, 0.17);
        --omnimux-accent-on-container: rgb(206, 206, 255);
      }
      ${buttonCss}
      ${css}
      #probe-ctx-danger-hover { ${lightHoverMatch[1]} }
      body[data-ds-dark-theme="true"] #probe-ctx-danger-hover { ${darkHoverMatch[1]} }
      #probe-perm-item-hover { ${permHoverMatch[1]} }
    `,
    viewportHeight: 800,
    html: `
      ${surfaceClasses.map(cls => `<div class="${cls}" data-probe-surface="${cls}"></div>`).join('\n')}
      <div class="omx-bot-context-menu" id="probe-ctx-text">
        <button type="button" class="button omx-bot-ctx-item">重命名</button>
        <button type="button" class="button omx-bot-ctx-item omx-bot-ctx-danger" id="probe-ctx-danger">删除 Bot</button>
        <button type="button" class="button omx-bot-ctx-item omx-bot-ctx-danger" id="probe-ctx-danger-hover">删除 Bot</button>
        <button type="button" class="omx-bot-ctx-swatch" id="probe-ctx-swatch" data-color="blue" aria-pressed="true"></button>
      </div>
      <div class="omx-perm-menu" id="probe-perm-menu">
        <div class="omx-perm-section-label" id="probe-perm-section">高风险</div>
        <button type="button" class="button omx-perm-item" data-danger="true" id="probe-perm-item">
          <span class="omx-perm-icon" id="probe-perm-icon">!</span>
          <span class="omx-perm-item-copy"><span class="omx-perm-item-name" id="probe-perm-name">完全访问</span></span>
        </button>
        <button type="button" class="button omx-perm-item" data-danger="true" id="probe-perm-item-hover">
          <span class="omx-perm-icon" id="probe-perm-hover-icon">!</span>
          <span class="omx-perm-item-copy"><span class="omx-perm-item-name" id="probe-perm-hover-name">完全访问</span></span>
        </button>
        <button type="button" class="button omx-perm-item" data-danger="true" data-selected="true" id="probe-perm-item-selected">
          <span class="omx-perm-icon" id="probe-perm-selected-icon">!</span>
          <span class="omx-perm-item-copy"><span class="omx-perm-item-name" id="probe-perm-selected-name">完全访问</span></span>
        </button>
      </div>
      <div class="omx-avatar-popover" id="probe-av-popover">
        <button type="button" class="omx-bot-swatch" id="probe-av-swatch" data-color="blue" aria-pressed="true"></button>
      </div>
      <span class="omx-agent-brand-profile-dot" id="probe-profile-dot"></span>
    `,
    measure: () => {
      const parseColor = str => {
        const s = String(str || '').trim()
        let m = s.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i)
        if (m) return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]), raw: s }
        m = s.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/i)
        if (m) return { r: Number(m[1]) * 255, g: Number(m[2]) * 255, b: Number(m[3]) * 255, a: m[4] === undefined ? 1 : Number(m[4]), raw: s }
        return null
      }
      const compositeOver = (fg, bg) => ({
        r: fg.r * fg.a + bg.r * (1 - fg.a),
        g: fg.g * fg.a + bg.g * (1 - fg.a),
        b: fg.b * fg.a + bg.b * (1 - fg.a),
        a: 1,
      })
      const lum = ({ r, g, b }) => {
        const ch = v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4) }
        return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)
      }
      const contrast = (c1, c2) => (Math.max(lum(c1), lum(c2)) + 0.05) / (Math.min(lum(c1), lum(c2)) + 0.05)
      const inspect = dark => {
        if (dark) document.body.setAttribute('data-ds-dark-theme', 'true')
        else document.body.removeAttribute('data-ds-dark-theme')
        const surfaces = [...document.querySelectorAll('[data-probe-surface]')].map(el => {
          const cs = getComputedStyle(el)
          return {
            cls: el.getAttribute('data-probe-surface'),
            bg: parseColor(cs.backgroundColor),
            backdrop: cs.backdropFilter || 'none',
          }
        })
        const menuBg = parseColor(getComputedStyle(document.getElementById('probe-ctx-text')).backgroundColor)
        const itemColor = parseColor(getComputedStyle(document.querySelector('#probe-ctx-text .omx-bot-ctx-item')).color)
        const dangerBtn = document.getElementById('probe-ctx-danger')
        const dangerColor = parseColor(getComputedStyle(dangerBtn).color)
        const dangerHoverBtn = document.getElementById('probe-ctx-danger-hover')
        const dangerHoverColor = parseColor(getComputedStyle(dangerHoverBtn).color)
        const dangerHoverBgRaw = parseColor(getComputedStyle(dangerHoverBtn).backgroundColor)
        const dangerHoverBg = dangerHoverBgRaw && dangerHoverBgRaw.a < 1 ? compositeOver(dangerHoverBgRaw, menuBg) : (dangerHoverBgRaw || menuBg)
        const permMenuBg = parseColor(getComputedStyle(document.getElementById('probe-perm-menu')).backgroundColor)
        const permSectionColor = parseColor(getComputedStyle(document.getElementById('probe-perm-section')).color)
        const permItemNameColor = parseColor(getComputedStyle(document.getElementById('probe-perm-name')).color)
        const permItemIconColor = parseColor(getComputedStyle(document.getElementById('probe-perm-icon')).color)
        const permHoverBtn = document.getElementById('probe-perm-item-hover')
        const permHoverBgRaw = parseColor(getComputedStyle(permHoverBtn).backgroundColor)
        const permHoverBg = permHoverBgRaw && permHoverBgRaw.a < 1 ? compositeOver(permHoverBgRaw, permMenuBg) : (permHoverBgRaw || permMenuBg)
        const permHoverNameColor = parseColor(getComputedStyle(document.getElementById('probe-perm-hover-name')).color)
        const permHoverIconColor = parseColor(getComputedStyle(document.getElementById('probe-perm-hover-icon')).color)
        const permSelectedNameRaw = getComputedStyle(document.getElementById('probe-perm-selected-name')).color
        const permSelectedIconRaw = getComputedStyle(document.getElementById('probe-perm-selected-icon')).color
        const swatchShadow = getComputedStyle(document.getElementById('probe-ctx-swatch')).boxShadow
        const avatarSwatchShadow = getComputedStyle(document.getElementById('probe-av-swatch')).boxShadow
        const profileDotShadow = getComputedStyle(document.getElementById('probe-profile-dot')).boxShadow
        return {
          surfaces,
          swatchShadow,
          avatarSwatchShadow,
          profileDotShadow,
          itemContrast: contrast(itemColor, menuBg),
          dangerContrast: contrast(dangerColor, menuBg),
          dangerHoverContrast: contrast(dangerHoverColor, dangerHoverBg),
          permSectionContrast: contrast(permSectionColor, permMenuBg),
          permItemNameContrast: contrast(permItemNameColor, permMenuBg),
          permItemIconContrast: contrast(permItemIconColor, permMenuBg),
          permHoverNameContrast: contrast(permHoverNameColor, permHoverBg),
          permHoverIconContrast: contrast(permHoverIconColor, permHoverBg),
          permSelectedNameRaw,
          permSelectedIconRaw,
        }
      }
      return {
        dark: inspect(true),
        light: inspect(false),
      }
    },
  })

  for (const [mode, res, expectedRgb] of [
    ['dark', probe.dark, 'rgb(44, 44, 46)'],
    ['light', probe.light, 'rgb(255, 255, 255)'],
  ]) {
    assert.equal(res.surfaces.length, surfaceClasses.length, `${mode}: probe must inspect all ${surfaceClasses.length} surfaces`)
    for (const s of res.surfaces) {
      assert.equal(s.backdrop, 'none', `${mode}: ${s.cls} must not apply backdrop-filter`)
      assert.equal(s.bg?.a, 1, `${mode}: ${s.cls} alpha must equal 1`)
      assert.equal(s.bg?.raw, expectedRgb, `${mode}: ${s.cls} must resolve to opaque ${expectedRgb}`)
    }
    assert.ok(res.swatchShadow.includes(expectedRgb), `${mode}: active swatch inner ring must use opaque ${expectedRgb}, got ${res.swatchShadow}`)
    assert.equal(/0\.64|0\.7\b/.test(res.swatchShadow), false, `${mode}: active swatch inner ring must not inherit translucent token`)
    assert.ok(res.avatarSwatchShadow.includes(expectedRgb), `${mode}: avatar popover swatch inner ring must use opaque ${expectedRgb}, got ${res.avatarSwatchShadow}`)
    assert.equal(/0\.64|0\.7\b/.test(res.avatarSwatchShadow), false, `${mode}: avatar popover swatch inner ring must not inherit translucent token`)
    assert.ok(res.profileDotShadow.includes(expectedRgb), `${mode}: profile dot cutout ring must use opaque ${expectedRgb}, got ${res.profileDotShadow}`)
    assert.equal(/0\.64|0\.7\b/.test(res.profileDotShadow), false, `${mode}: profile dot cutout ring must not inherit translucent token`)
    assert.ok(res.itemContrast >= 10, `${mode}: context menu item contrast ${res.itemContrast.toFixed(2)} must be >= 10:1`)
    assert.ok(res.dangerContrast >= 4.5, `${mode}: context menu danger item contrast ${res.dangerContrast.toFixed(2)} must be >= 4.5:1`)
    assert.ok(res.dangerHoverContrast >= 4.5, `${mode}: context menu danger hover/focus contrast ${res.dangerHoverContrast.toFixed(2)} must be >= 4.5:1`)
    assert.ok(res.permSectionContrast >= 4.5, `${mode}: perm menu danger section label contrast ${res.permSectionContrast.toFixed(2)} must be >= 4.5:1`)
    assert.ok(res.permItemNameContrast >= 4.5, `${mode}: perm menu danger item name contrast ${res.permItemNameContrast.toFixed(2)} must be >= 4.5:1`)
    assert.ok(res.permItemIconContrast >= 4.5, `${mode}: perm menu danger item icon contrast ${res.permItemIconContrast.toFixed(2)} must be >= 4.5:1`)
    assert.ok(res.permHoverNameContrast >= 4.5, `${mode}: perm menu danger hover item name contrast ${res.permHoverNameContrast.toFixed(2)} must be >= 4.5:1`)
    assert.ok(res.permHoverIconContrast >= 4.5, `${mode}: perm menu danger hover item icon contrast ${res.permHoverIconContrast.toFixed(2)} must be >= 4.5:1`)
    assert.equal(res.permSelectedNameRaw, res.permSelectedIconRaw, `${mode}: selected danger perm item name must match icon accent color`)
  }
})

test('Folder card hover, focus-within, and menu-open fade mask clears overlaid action buttons and resets on coarse touch (#1637)', () => {
  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  const buttonCss = readFileSync(join(repoRoot, 'packages/dsh-ui-kit/src/button/Button.module.css'), 'utf8')

  assert.match(
    css,
    /\.omx-bot-section-head:hover\s*>\s*\.omx-bot-folder-toggle\s+\.omx-bot-row-body,\s*\.omx-bot-section-head:focus-within\s*>\s*\.omx-bot-folder-toggle\s+\.omx-bot-row-body,\s*\.omx-bot-section-head\[data-menu-open='true'\]\s*>\s*\.omx-bot-folder-toggle\s+\.omx-bot-row-body\s*\{\s*mask-image:\s*linear-gradient\(to left,\s*transparent 48px,\s*black 68px\);\s*-webkit-mask-image:\s*linear-gradient\(to left,\s*transparent 48px,\s*black 68px\);/s,
    'folder card hover, focus-within, and menu-open must apply 48px..68px right-edge fade mask',
  )
  const coarseStart = css.indexOf('@media (hover: none) and (pointer: coarse)', css.indexOf('.omx-bot-line[data-has-waits'))
  assert.ok(coarseStart > 0, 'coarse touch media block for sidebar rows must exist')
  let depth = 0
  let coarseEnd = coarseStart
  for (let i = css.indexOf('{', coarseStart); i < css.length; i++) {
    if (css.charAt(i) === '{') depth++
    else if (css.charAt(i) === '}') {
      depth--
      if (depth === 0) { coarseEnd = i + 1; break }
    }
  }
  const coarseBlock = css.slice(coarseStart, coarseEnd)
  assert.match(
    coarseBlock,
    /\.omx-bot-section-head\[data-menu-open='true'\]\s+\.omx-bot-urgent-badge\s*\{\s*opacity:\s*1;\s*pointer-events:\s*auto;/s,
    'coarse touch media must restore urgent badge when menu is open',
  )
  assert.match(
    coarseBlock,
    /\.omx-bot-section-head:hover\s*>\s*\.omx-bot-folder-toggle\s+\.omx-bot-row-body,\s*\.omx-bot-section-head:focus-within\s*>\s*\.omx-bot-folder-toggle\s+\.omx-bot-row-body,\s*\.omx-bot-section-head\[data-menu-open='true'\]\s*>\s*\.omx-bot-folder-toggle\s+\.omx-bot-row-body\s*\{\s*mask-image:\s*none;\s*-webkit-mask-image:\s*none;/s,
    'coarse touch media must clear folder card fade mask for static action buttons',
  )

  const folderMarkup = (id, width, attrs = '') => `
    <div style="width:${width}px">
      <div class="omx-bot-line omx-bot-section-head" id="${id}" ${attrs}>
        <button type="button" class="omx-bot-folder-toggle omx-bot-section-toggle">
          <span class="omx-bot-folder-icon-tile" aria-hidden="true"></span>
          <span class="omx-bot-row-body">
            <span class="omx-bot-row-top"><span class="omx-bot-row-name">内容创作与社媒投放全链路协作组</span></span>
            <span class="omx-bot-row-sub">4 个 Bot</span>
          </span>
        </button>
        <span class="omx-bot-row-end-controls">
          <button type="button" class="button iconOnly xs omx-bot-fold-btn"></button>
          <button type="button" class="button iconOnly xs omx-bot-fold-btn"></button>
        </span>
      </div>
    </div>
  `

  const probe = runStyleDomProbe({
    name: 'bots-folder-hover-fade-mask',
    styles: `
      :root {
        --omnimux-motion-dur-fast: 0ms;
        --omnimux-motion-dur-press: 0ms;
        --dsw-radius-md: 12px;
        --dsw-alias-bg-module-platform: rgb(53, 54, 56);
        --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
        --dsw-alias-label-primary: rgb(249, 250, 251);
        --dsw-alias-label-secondary: rgb(207, 211, 214);
        --dsw-alias-label-tertiary: rgb(173, 178, 184);
      }
      ${buttonCss}
      ${css}
    `,
    viewportHeight: 600,
    html: `
      ${folderMarkup('probe-rest', 260)}
      ${folderMarkup('probe-menu-260', 260, 'data-menu-open="true"')}
      ${folderMarkup('probe-menu-220', 220, 'data-menu-open="true"')}
      ${folderMarkup('probe-focus', 260)}
      <div style="width:260px">
        <div class="omx-bot-line omx-bot-section-head" id="probe-rename">
          <div class="omx-bot-inline-rename-wrap" data-row-kind="section">
            <span class="omx-bot-folder-icon-tile" aria-hidden="true"></span>
            <div class="omx-bot-row-body"><input type="text" id="probe-rename-input" value="长分组重命名输入测试" /></div>
          </div>
        </div>
      </div>
    `,
    measure: () => {
      const read = (id) => {
        const head = document.getElementById(id)
        const body = head.querySelector('.omx-bot-row-body')
        const controls = head.querySelector('.omx-bot-row-end-controls')
        const bcs = getComputedStyle(body)
        const br = body.getBoundingClientRect()
        const cr = controls ? controls.getBoundingClientRect() : null
        return {
          maskImage: bcs.maskImage || bcs.webkitMaskImage || 'none',
          controlsOpacity: controls ? getComputedStyle(controls).opacity : null,
          clearanceNeeded: cr ? Math.round((br.right - cr.left) * 10) / 10 : null,
        }
      }
      const rest = read('probe-rest')
      const menu260 = read('probe-menu-260')
      const menu220 = read('probe-menu-220')
      document.querySelector('#probe-focus .omx-bot-folder-toggle').focus()
      const focused = read('probe-focus')
      document.getElementById('probe-rename-input').focus()
      const renameFocused = read('probe-rename')
      return { rest, menu260, menu220, focused, renameFocused }
    },
  })

  assert.equal(probe.rest.maskImage, 'none', 'resting folder card must not apply fade mask')
  assert.equal(probe.rest.controlsOpacity, '0', 'resting folder card must hide action buttons')
  for (const [label, state] of [
    ['menu260', probe.menu260],
    ['menu220', probe.menu220],
    ['focused', probe.focused],
  ]) {
    assert.equal(state.controlsOpacity, '1', `${label}: action buttons must be visible`)
    assert.equal(
      state.maskImage,
      'linear-gradient(to left, rgba(0, 0, 0, 0) 48px, rgb(0, 0, 0) 68px)',
      `${label}: unexpected computed fade mask ${state.maskImage}`,
    )
    assert.ok(
      typeof state.clearanceNeeded === 'number' && state.clearanceNeeded > 0 && state.clearanceNeeded <= 48,
      `${label}: overlaid controls need ${state.clearanceNeeded}px (expected >0 and <=48px)`,
    )
  }
  assert.equal(probe.renameFocused.maskImage, 'none', 'inline rename row must stay unmasked even when focused')
})

test('Bot avatar popover and inspector color pickers localize all 19 swatch labels, tooltips, and active readouts (#1667)', async t => {
  const h = mountSidebar(t)
  const { React, root, dom, mod } = h
  const doc = dom.window.document
  const { DEFAULT_BOT_COLORS, BOT_COLOR_KEYS, resolveBotColorLabel, BotAvatarPopover, BotInspector, zh, en } = mod
  const tZh = makeTranslator(zh)
  const tEn = makeTranslator(en)

  assert.equal(resolveBotColorLabel('toString', tZh), 'toString')
  assert.equal(resolveBotColorLabel('constructor', tZh), 'constructor')
  assert.equal(resolveBotColorLabel('', tZh), '默认无色')

  assert.equal(DEFAULT_BOT_COLORS.length, 19)
  assert.deepEqual(Object.keys(BOT_COLOR_KEYS).sort(), [...DEFAULT_BOT_COLORS].sort())
  const colorKeysMap = new Map(Object.entries(BOT_COLOR_KEYS))
  const zhMap = new Map(Object.entries(zh))
  const enMap = new Map(Object.entries(en))
  const zhLabels = []
  const enLabels = []
  for (const color of DEFAULT_BOT_COLORS) {
    const key = colorKeysMap.get(color)
    const zhLabel = zhMap.get(key)
    const enLabel = enMap.get(key)
    assert.ok(typeof zhLabel === 'string' && zhLabel.trim().length > 0, `missing zh label for ${color} (${key})`)
    assert.ok(typeof enLabel === 'string' && enLabel.trim().length > 0, `missing en label for ${color} (${key})`)
    assert.equal(/[a-z]/i.test(zhLabel), false, `zh label for ${color} must not contain ASCII letters: ${zhLabel}`)
    assert.equal(zhLabel.includes('·'), false, `zh label for ${color} must not contain middle dot: ${zhLabel}`)
    zhLabels.push(zhLabel)
    enLabels.push(enLabel)
  }
  assert.equal(new Set(zhLabels).size, 19, 'all 19 zh bot color labels must be unique')
  assert.equal(new Set(enLabels).size, 19, 'all 19 en bot color labels must be unique')

  const renderAvatar = async (tFn, initialColor = 'green') => {
    let latest = initialColor
    const Wrapper = () => {
      const [c, setC] = React.useState(initialColor)
      return React.createElement(BotAvatarPopover, {
        value: undefined,
        color: c,
        onChange: () => {},
        onColorChange: next => { latest = next; setC(next) },
        t: tFn,
      })
    }
    await React.act(async () => { root.render(React.createElement(Wrapper)) })
    await React.act(async () => { doc.querySelector('.omx-bot-hero-avatar-btn').click() })
    const pop = doc.body.querySelector('.omx-avatar-popover')
    assert.ok(pop, 'avatar popover must open')
    return { pop, getLatest: () => latest }
  }

  const zhAv = await renderAvatar(tZh, 'green')
  const zhAvSwatches = [...zhAv.pop.querySelectorAll('.omx-bot-swatch')]
  assert.equal(zhAvSwatches.length, 19)
  assert.equal(zhAv.pop.querySelector('.omx-bot-section-color-value')?.textContent?.trim(), '绿色')
  assert.deepEqual(zhAvSwatches.map(el => el.getAttribute('title')), zhLabels)
  assert.deepEqual(zhAvSwatches.map(el => el.getAttribute('aria-label')), zhLabels.map(label => `选择颜色 ${label}`))
  await React.act(async () => { zhAv.pop.querySelector('.omx-bot-swatch[data-color="cobalt"]').click() })
  assert.equal(zhAv.getLatest(), 'cobalt')
  assert.equal(zhAv.pop.querySelector('.omx-bot-section-color-value')?.textContent?.trim(), '钴蓝')

  await React.act(async () => { root.render(null) })
  const enAv = await renderAvatar(tEn, 'green')
  const enAvSwatches = [...enAv.pop.querySelectorAll('.omx-bot-swatch')]
  assert.equal(enAvSwatches.length, 19)
  assert.equal(enAv.pop.querySelector('.omx-bot-section-color-value')?.textContent?.trim(), 'Green')
  assert.deepEqual(enAvSwatches.map(el => el.getAttribute('title')), enLabels)
  assert.deepEqual(enAvSwatches.map(el => el.getAttribute('aria-label')), enLabels.map(label => `Select color ${label}`))

  const snapshot = {
    readOnly: false,
    bots: [{
      id: 'b-lead',
      name: '主策划',
      role: '统筹',
      sessionId: 's-lead',
      color: 'blue',
      workDir: '/projects/demo',
      extraDirs: [],
      instructions: '',
      model: 'deepseek/deepseek-chat',
      effort: 'high',
      permission: 'ask',
      segments: [],
      tasks: [],
    }],
    mainBotIds: ['b-lead'],
    sections: [],
    rooms: [],
    privateArchives: [],
    tasks: [],
    works: [],
    recentStoppedWorks: [],
    pausedWorks: [],
    approvals: [],
    waiting: {},
    prefs: {},
  }
  const client = {
    resolveApproval: async () => ({ ok: true }),
    resumeWork: async () => ({ ok: true }),
    cancelWork: async () => ({ ok: true }),
    stopTask: async () => ({ ok: true }),
    readCatalogs: async () => ({ models: [], agentPresets: [], permissions: { options: [], defaultPreset: 'ask' } }),
  }
  for (const [label, tFn, expectedActive, expectedTitles, expectedAria] of [
    ['zh', tZh, '蓝色', zhLabels, zhLabels.map(item => `选择颜色 ${item}`)],
    ['en', tEn, 'Blue', enLabels, enLabels.map(item => `Select color ${item}`)],
  ]) {
    await React.act(async () => { root.render(null) })
    await React.act(async () => {
      root.render(React.createElement(BotInspector, {
        t: tFn,
        useTabInfo: () => ({ tab: { navigation: { params: { sessionId: 's-lead' } } } }),
        useBots: sel => sel(snapshot),
        useSessionStatus: sel => sel(new Map([['s-lead', { running: false }]])),
        botsClient: client,
        openSession: () => {},
        run: async () => ({ ok: true, bot: snapshot.bots[0] }),
        readCatalogs: client.readCatalogs,
      }))
    })
    const settingsTab = [...doc.querySelectorAll('[role="tab"]')].find(el => el.textContent?.trim() === tFn('tabSettings'))
    assert.ok(settingsTab, `${label}: settings tab must exist`)
    await React.act(async () => { settingsTab.click() })
    await React.act(async () => { await new Promise(r => setTimeout(r, 0)) })
    const swatches = [...doc.querySelectorAll('.omx-bot-swatches .omx-bot-swatch')]
    assert.equal(swatches.length, 19, `${label}: inspector must render all 19 swatches`)
    assert.equal(doc.querySelector('.omx-bot-section-color-value')?.textContent?.trim(), expectedActive)
    assert.deepEqual(swatches.map(el => el.getAttribute('title')), expectedTitles)
    assert.deepEqual(swatches.map(el => el.getAttribute('aria-label')), expectedAria)
  }
})
