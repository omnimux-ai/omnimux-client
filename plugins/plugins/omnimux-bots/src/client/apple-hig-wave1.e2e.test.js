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
import { SECTION_COLORS } from '../protocol.js'
import { zh, en } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../..')
const require = createRequire(import.meta.url)

async function compileWave1Bundle() {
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
        export { AttentionInbox, ApprovalRejectEditor } from './AttentionInbox.jsx'
        export { GroupChatView } from './GroupChatView.jsx'
        export { MentionInput } from './MentionInput.jsx'
        export { MemoryPanel } from './MemoryPanel.jsx'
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

const BUNDLE_CODE = await compileWave1Bundle()

function makeTranslator(dict) {
  return (key, params = {}) => {
    let text = dict[key] ?? key
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v))
    }
    return text
  }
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

  dom.window.innerWidth = 1280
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
    rafTimers.delete(id)
    clearTimeout(id)
  }

  const copied = []
  Object.defineProperty(dom.window.navigator, 'clipboard', {
    configurable: true,
    value: {
      async writeText(val) {
        copied.push(String(val))
      },
    },
  })

  const globalKeys = [
    'window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent',
    'CustomEvent', 'getComputedStyle', 'DOMParser', 'MutationObserver', 'ResizeObserver',
    'requestAnimationFrame', 'cancelAnimationFrame', 'navigator',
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

  const container = dom.window.document.getElementById('root')
  const root = createRoot(container)
  const tFn = makeTranslator(ui.zh)

  t.after(async () => {
    for (const id of rafTimers) clearTimeout(id)
    rafTimers.clear()
    await act(async () => {
      root.unmount()
      await new Promise(r => setTimeout(r, 10))
    })
    for (const [key, desc] of prevGlobals) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else delete globalThis[key]
    }
    dom.window.close()
  })

  const flush = async () => {
    await act(async () => {
      await new Promise(r => setTimeout(r, 16))
    })
  }

  const setInputValue = (el, nextValue) => {
    const proto = el.tagName === 'TEXTAREA'
      ? dom.window.HTMLTextAreaElement.prototype
      : dom.window.HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    setter?.call(el, nextValue)
    el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    el.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  }

  const dispatchKey = (target, key, opts = {}) => {
    const ev = new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts })
    if (opts.keyCode !== undefined) {
      Object.defineProperty(ev, 'keyCode', { value: opts.keyCode })
    }
    if (opts.isComposing !== undefined) {
      Object.defineProperty(ev, 'isComposing', { value: opts.isComposing })
    }
    target.dispatchEvent(ev)
    return ev
  }

  const createHook = value => selector => (typeof selector === 'function' ? selector(value) : value)

  return { dom, doc: dom.window.document, ui, React, act, root, container, t: tFn, flush, copied, setInputValue, dispatchKey, createHook }
}

function baseSnapshot(overrides = {}) {
  return {
    phase: 'ready',
    revision: 1,
    bots: [
      { id: 'bot-lead', name: '主编', role: 'Lead', workspaceId: 'ws-1', sessionId: 's-lead', segments: [], tasks: [], sectionId: 'sec-a' },
      { id: 'bot-dev', name: '研发', role: 'Dev', workspaceId: 'ws-1', sessionId: 's-dev', segments: [], tasks: [], sectionId: 'sec-a' },
      { id: 'bot-qa', name: '质检', role: 'QA', workspaceId: 'ws-1', sessionId: 's-qa', segments: [], tasks: [] },
      { id: 'bot-ops', name: '运维', role: 'Ops', workspaceId: 'ws-1', sessionId: 's-ops', segments: [], tasks: [], sectionId: 'sec-a' },
      { id: 'bot-doc', name: '文档', role: 'Docs', workspaceId: 'ws-1', sessionId: 's-doc', segments: [], tasks: [], sectionId: 'sec-a' },
    ],
    mainBotIds: ['bot-lead'],
    sections: [
      { id: 'sec-a', name: '核心组', order: 0, color: 'blue', collapsed: false },
      { id: 'sec-b', name: '外围组', order: 1, color: 'orange', collapsed: false },
    ],
    rooms: [
      { id: 'room-1', name: '发布群', members: ['bot-lead', 'bot-dev'], sectionId: 'sec-a', createdAt: 100 },
    ],
    roomRows: [],
    privateArchives: [],
    ownedSessionIds: ['s-lead', 's-dev', 's-qa', 's-ops', 's-doc'],
    blockedSessionIds: [],
    approvals: [],
    pausedWorks: [],
    waiting: {},
    botActivity: {},
    prefs: {},
    ...overrides,
  }
}

function createDragDataTransfer() {
  const store = new Map()
  return {
    effectAllowed: 'move',
    dropEffect: 'move',
    setData(type, val) { store.set(type, String(val)) },
    getData(type) { return store.get(type) ?? '' },
  }
}

test('Wave 1: sidebar right-click context menu on Bot/Group/Section, cascading submenu, inline colors, and ConfirmModal safety', async t => {
  const h = mountDom(t)
  const calls = []
  const deletedGroups = []
  const snapshot = baseSnapshot()
  const statuses = new Map([['s-dev', { running: true }]])
  const run = async payload => {
    calls.push(payload)
    return { ok: true }
  }
  const botsClient = {
    deleteGroup: async roomId => {
      deletedGroups.push(roomId)
      return { ok: true }
    },
  }

  const renderTree = async (snap = snapshot, wide = true) => {
    await h.act(async () => {
      h.root.render(h.React.createElement(h.ui.BotTree, {
        t: h.t,
        wide,
        expandSidebar() {},
        useBots: h.createHook(snap),
        usePanelInfo: h.createHook({ activePanelId: null }),
        botsClient,
        useSessions: h.createHook({ ids: ['s-lead'], byId: { 's-lead': { retainedBy: { mainView: 1 } } } }),
        useWorkspaces: h.createHook({ items: [{ workspaceId: 'ws-1', title: 'Main Workspace' }] }),
        useSessionStatus: h.createHook(statuses),
        run,
        refresh() {},
        openSession() {},
        openRoom() {},
        createGroup: async () => ({ id: 'room-new' }),
      }))
    })
    await h.flush()
  }

  await renderTree()

  // Bot right-click menu: Pin, cascading Move to section (ArrowRight / ArrowLeft / 2-step Escape), Set main, Stop, Copy ID, Delete (ConfirmModal)
  const devLine = h.container.querySelector('[data-bot-id="bot-dev"] .omx-bot-line')
  assert.ok(devLine)
  await h.act(async () => {
    devLine.dispatchEvent(new h.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }))
  })
  await h.flush()

  let menu = h.doc.body.querySelector('.omx-bot-context-menu')
  assert.ok(menu)
  assert.equal(menu.parentElement, h.doc.body)
  assert.equal(menu.getAttribute('role'), 'menu')

  const moveItem = [...menu.querySelectorAll('[role="menuitem"]')].find(el => el.textContent.includes('移至分组'))
  assert.ok(moveItem)
  await h.act(async () => { moveItem.focus() })
  await h.act(async () => { h.dispatchKey(moveItem, 'ArrowRight') })
  await h.flush()

  const submenu = h.doc.body.querySelector('.omx-bot-context-submenu')
  assert.ok(submenu)
  const secACheck = [...submenu.querySelectorAll('[role="menuitemcheckbox"]')].find(el => el.textContent.includes('核心组'))
  assert.equal(secACheck?.getAttribute('aria-checked'), 'true')

  // 1st Escape closes submenu only and restores focus to moveItem; ArrowRight reopens
  await h.act(async () => { h.dispatchKey(secACheck, 'Escape') })
  await h.flush()
  assert.equal(h.doc.body.querySelector('.omx-bot-context-submenu'), null)
  assert.ok(h.doc.body.querySelector('.omx-bot-context-menu'))
  assert.equal(h.doc.activeElement, moveItem)

  await h.act(async () => { h.dispatchKey(moveItem, 'ArrowRight') })
  await h.flush()
  const secBCheck = [...h.doc.body.querySelectorAll('.omx-bot-context-submenu [role="menuitemcheckbox"]')].find(el => el.textContent.includes('外围组'))
  await h.act(async () => { secBCheck.click() })
  await h.flush()
  assert.deepEqual(calls.at(-1), { action: 'setFlags', botId: 'bot-dev', sectionId: 'sec-b' })
  assert.equal(h.doc.body.querySelector('.omx-bot-context-menu'), null)

  // Reopen Bot menu: Pin (moves bot-dev into top Pinned section, so re-query its live DOM line afterward)
  const getDevLine = () => h.container.querySelector('[data-bot-id="bot-dev"] .omx-bot-line')
  await h.act(async () => {
    getDevLine().dispatchEvent(new h.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }))
  })
  await h.flush()
  await h.act(async () => {
    ;[...h.doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.includes('置顶')).click()
  })
  await h.flush()
  assert.deepEqual(calls.at(-1), { action: 'setFlags', botId: 'bot-dev', pinned: true })

  // Set main & Stop run & Copy ID
  await h.act(async () => {
    getDevLine().dispatchEvent(new h.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }))
  })
  await h.flush()
  await h.act(async () => {
    ;[...h.doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.includes('设为主要 Bot')).click()
  })
  await h.flush()
  assert.deepEqual(calls.at(-1), { action: 'setMain', botId: 'bot-dev', main: true })

  await h.act(async () => {
    getDevLine().dispatchEvent(new h.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }))
  })
  await h.flush()
  await h.act(async () => {
    ;[...h.doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.includes('停止运行')).click()
  })
  await h.flush()
  assert.deepEqual(calls.at(-1), { action: 'stopBot', botId: 'bot-dev' })

  await h.act(async () => {
    getDevLine().dispatchEvent(new h.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }))
  })
  await h.flush()
  await h.act(async () => {
    ;[...h.doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.includes('复制 Bot ID')).click()
  })
  await h.flush()
  assert.equal(h.copied.at(-1), 'bot-dev')
  assert.equal(h.doc.body.querySelector('.omx-bot-toast')?.textContent?.trim(), '已复制 ID')

  // Delete Bot opens ConfirmModal without calling deleteBot immediately
  const beforeDeleteCount = calls.filter(c => c.action === 'deleteBot').length
  await h.act(async () => {
    getDevLine().dispatchEvent(new h.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }))
  })
  await h.flush()
  await h.act(async () => {
    ;[...h.doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.includes('删除 Bot')).click()
  })
  await h.flush()
  assert.equal(calls.filter(c => c.action === 'deleteBot').length, beforeDeleteCount)
  assert.ok(h.doc.body.querySelector('[role="dialog"], [role="alertdialog"]'))
  await h.act(async () => {
    ;[...h.doc.body.querySelectorAll('button')].find(el => el.textContent.trim() === '取消')?.click()
  })
  await h.flush()

  // Group right-click menu: Move to section (saveSection add), Copy ID, Delete group (ConfirmModal)
  const roomLine = h.container.querySelector('[data-room-id="room-1"].omx-group-line')
  assert.ok(roomLine)
  await h.act(async () => {
    roomLine.dispatchEvent(new h.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 160 }))
  })
  await h.flush()
  const roomMove = [...h.doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.includes('移至分组'))
  await h.act(async () => { roomMove.click() })
  await h.flush()
  const roomSecB = [...h.doc.body.querySelectorAll('.omx-bot-context-submenu [role="menuitemcheckbox"]')].find(el => el.textContent.includes('外围组'))
  await h.act(async () => { roomSecB.click() })
  await h.flush()
  assert.deepEqual(calls.at(-1), { action: 'saveSection', id: 'sec-b', add: ['room-1'] })

  await h.act(async () => {
    roomLine.dispatchEvent(new h.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 160 }))
  })
  await h.flush()
  await h.act(async () => {
    ;[...h.doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.includes('复制群 ID')).click()
  })
  await h.flush()
  assert.equal(h.copied.at(-1), 'room-1')

  await h.act(async () => {
    roomLine.dispatchEvent(new h.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 160 }))
  })
  await h.flush()
  await h.act(async () => {
    ;[...h.doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.includes('删除群聊')).click()
  })
  await h.flush()
  assert.equal(deletedGroups.length, 0)
  assert.ok(h.doc.body.querySelector('[role="dialog"], [role="alertdialog"]'))
  await h.act(async () => {
    ;[...h.doc.body.querySelectorAll('button')].find(el => el.textContent.trim() === '取消')?.click()
  })
  await h.flush()

  // Section right-click menu: verify all SECTION_COLORS swatches, color change, move down, New bot here (defaultSectionId)
  const secAHead = h.container.querySelector('[data-section-id="sec-a"] .omx-bot-section-head')
  await h.act(async () => {
    secAHead.dispatchEvent(new h.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 60 }))
  })
  await h.flush()
  const swatches = [...h.doc.body.querySelectorAll('.omx-bot-ctx-swatch')]
  assert.deepEqual(swatches.map(el => el.getAttribute('data-color')), ['none', ...SECTION_COLORS])
  await h.act(async () => {
    swatches.find(el => el.getAttribute('data-color') === 'orange').click()
  })
  await h.flush()
  assert.deepEqual(calls.at(-1), { action: 'saveSection', id: 'sec-a', color: 'orange' })

  await h.act(async () => {
    secAHead.dispatchEvent(new h.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 60 }))
  })
  await h.flush()
  await h.act(async () => {
    ;[...h.doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.trim() === '下移').click()
  })
  await h.flush()
  assert.deepEqual(calls.at(-1), { action: 'reorderSections', ids: ['sec-b', 'sec-a'] })

  await h.act(async () => {
    secAHead.dispatchEvent(new h.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 60 }))
  })
  await h.flush()
  await h.act(async () => {
    ;[...h.doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.trim() === '新建 Bot').click()
  })
  await h.flush()
  const createDialog = h.doc.body.querySelector('[role="dialog"]')
  assert.ok(createDialog)
  assert.equal(createDialog.querySelector('.omx-bot-advanced-toggle'), null, 'create mode must omit More options toggle')
  assert.equal(createDialog.querySelector('.omx-bot-advanced-panel'), null, 'create mode must omit More options panel')
  const createNameInput = createDialog.querySelector('input[placeholder="输入 Bot 名称"]')
  assert.ok(createNameInput)
  await h.act(async () => {
    const prev = createNameInput.value
    createNameInput.value = '核心助手'
    createNameInput._valueTracker?.setValue(prev)
    createNameInput.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }))
  })
  await h.flush()
  await h.act(async () => {
    createDialog.querySelector('button[type="submit"]').click()
  })
  await h.flush()
  assert.equal(calls.at(-1)?.action, 'createBot')
  assert.equal(calls.at(-1)?.name, '核心助手')
  assert.equal(calls.at(-1)?.sectionId, 'sec-a', 'folder-triggered create must still preserve defaultSectionId silently')

  // Sole main bot: removeMainBot must be disabled
  const leadLine = h.container.querySelector('[data-bot-id="bot-lead"] .omx-bot-line')
  await h.act(async () => {
    leadLine.dispatchEvent(new h.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 80 }))
  })
  await h.flush()
  const removeMainItem = [...h.doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.includes('取消主要 Bot'))
  assert.equal(removeMainItem?.disabled, true)
  // Hovering moveToSection does NOT steal focus from first menu item
  const leadMoveItem = [...h.doc.body.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')].find(el => el.textContent.includes('移至分组'))
  const focusBeforeHover = h.doc.activeElement
  await h.act(async () => {
    leadMoveItem.dispatchEvent(new h.dom.window.MouseEvent('mouseover', { bubbles: true }))
  })
  await h.flush()
  assert.ok(h.doc.body.querySelector('.omx-bot-context-submenu'))
  assert.equal(h.doc.activeElement, focusBeforeHover)
})

test('Wave 1: F2 inline rename guards IME, deduplicates Enter+Blur, restores focus after remount, and cancels on rail collapse', async t => {
  const h = mountDom(t)
  const calls = []
  const snapshot = baseSnapshot()
  const run = async payload => {
    calls.push(payload)
    return { ok: true }
  }

  const renderTree = async (wide = true) => {
    await h.act(async () => {
      h.root.render(h.React.createElement(h.ui.BotTree, {
        t: h.t,
        wide,
        expandSidebar() {},
        useBots: h.createHook(snapshot),
        usePanelInfo: h.createHook({ activePanelId: null }),
        botsClient: {},
        useSessions: h.createHook({ ids: ['s-lead'], byId: { 's-lead': { retainedBy: { mainView: 1 } } } }),
        useWorkspaces: h.createHook({ items: [{ workspaceId: 'ws-1', title: 'Main Workspace' }] }),
        useSessionStatus: h.createHook(new Map()),
        run,
        refresh() {},
        openSession() {},
        openRoom() {},
      }))
    })
    await h.flush()
  }

  await renderTree(true)
  const toggleA = h.container.querySelector('[data-section-id="sec-a"] .omx-bot-section-toggle')
  await h.act(async () => {
    toggleA.focus()
    h.dispatchKey(toggleA, 'F2')
  })
  await h.flush()

  const findRenameInput = () => h.container.querySelector('input.omx-bot-section-rename-input, .omx-bot-section-rename-input input')
  let input = findRenameInput()
  assert.ok(input)
  await h.act(async () => { h.setInputValue(input, '核心团队') })

  // IME composing Enter (keyCode 229 and isComposing) must NOT submit
  await h.act(async () => { h.dispatchKey(input, 'Enter', { isComposing: true }) })
  await h.act(async () => { h.dispatchKey(input, 'Enter', { keyCode: 229 }) })
  assert.equal(calls.length, 0)
  assert.ok(findRenameInput())

  // Escape cancels and restores focus to the remounted section toggle button
  await h.act(async () => { h.dispatchKey(input, 'Escape') })
  await h.flush()
  assert.equal(calls.length, 0)
  assert.equal(findRenameInput(), null)
  const remountedToggle = h.container.querySelector('[data-section-id="sec-a"] .omx-bot-section-toggle')
  assert.equal(h.doc.activeElement, remountedToggle)

  // Enter followed immediately by Blur submits exactly once
  await h.act(async () => { h.dispatchKey(remountedToggle, 'F2') })
  await h.flush()
  input = findRenameInput()
  await h.act(async () => { h.setInputValue(input, '新核心组') })
  await h.act(async () => {
    h.dispatchKey(input, 'Enter')
    input.dispatchEvent(new h.dom.window.FocusEvent('blur', { bubbles: false }))
  })
  await h.flush()
  assert.equal(calls.filter(c => c.action === 'saveSection' && c.name === '新核心组').length, 1)

  // Rail collapse cancels active inline rename
  const toggleB = h.container.querySelector('[data-section-id="sec-b"] .omx-bot-section-toggle')
  await h.act(async () => { h.dispatchKey(toggleB, 'F2') })
  await h.flush()
  assert.ok(findRenameInput())
  await renderTree(false)
  assert.equal(findRenameInput(), null)
  await renderTree(true)
  assert.equal(findRenameInput(), null)
})

test('Wave 1: drag-and-drop moves bots/groups/sections, Alt+Arrow reorders sections, and collapsed section shows avatar pile + status priority', async t => {
  const h = mountDom(t)
  const calls = []
  const snapshot = baseSnapshot({
    sections: [
      { id: 'sec-a', name: '核心组', order: 0, color: 'blue', collapsed: true },
      { id: 'sec-b', name: '外围组', order: 1, color: 'green', collapsed: false },
    ],
    approvals: [{ id: 'app-1', botId: 'bot-dev', sessionId: 's-dev', toolName: 'bash', reason: 'Approve test', answerable: true }],
  })
  const statuses = new Map([['s-lead', { running: true }], ['s-dev', { pendingInteraction: true }]])
  const run = async payload => {
    calls.push(payload)
    return { ok: true }
  }

  await h.act(async () => {
    h.root.render(h.React.createElement(h.ui.BotTree, {
      t: h.t,
      wide: true,
      expandSidebar() {},
      useBots: h.createHook(snapshot),
      usePanelInfo: h.createHook({ activePanelId: null }),
      botsClient: {},
      useSessions: h.createHook({ ids: ['s-lead'], byId: { 's-lead': { retainedBy: { mainView: 1 } } } }),
      useWorkspaces: h.createHook({ items: [{ workspaceId: 'ws-1', title: 'Main Workspace' }] }),
      useSessionStatus: h.createHook(statuses),
      run,
      refresh() {},
      openSession() {},
      openRoom() {},
    }))
  })
  await h.flush()

  // Collapsed folder card keeps 54px two-line count subtitle and pending approval badge (no legacy avatar pile).
  const secA = h.container.querySelector('[data-section-id="sec-a"]')
  const secAToggle = secA.querySelector('.omx-bot-folder-toggle')
  assert.ok(secAToggle)
  assert.match(secA.querySelector('.omx-bot-row-sub')?.textContent ?? '', /项/)
  assert.equal(secA.querySelector('[data-section-urgent="sec-a"]')?.textContent?.trim(), '1')

  // Alt+ArrowDown on sec-a reorders sections
  await h.act(async () => {
    h.dispatchKey(secAToggle, 'ArrowDown', { altKey: true })
  })
  await h.flush()
  assert.deepEqual(calls.at(-1), { action: 'reorderSections', ids: ['sec-b', 'sec-a'] })

  // Drag bot-qa into sec-b
  const qaLine = h.container.querySelector('[data-bot-id="bot-qa"] .omx-bot-line')
  const secB = h.container.querySelector('[data-section-id="sec-b"]')
  const dt1 = createDragDataTransfer()
  const makeDragEvent = (type, dataTransfer, extra = {}) => {
    const ev = new h.dom.window.Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(ev, 'dataTransfer', { value: dataTransfer })
    for (const [k, v] of Object.entries(extra)) {
      Object.defineProperty(ev, k, { value: v })
    }
    return ev
  }
  await h.act(async () => { qaLine.dispatchEvent(makeDragEvent('dragstart', dt1)) })
  await h.act(async () => { secB.dispatchEvent(makeDragEvent('dragover', dt1)) })
  await h.act(async () => { secB.dispatchEvent(makeDragEvent('drop', dt1)) })
  await h.flush()
  assert.deepEqual(calls.at(-1), { action: 'setFlags', botId: 'bot-qa', sectionId: 'sec-b' })

  // Expand sec-a and drag room-1 onto temporary bottom no-folder tray -> saveSection remove from sec-a
  await h.act(async () => { secAToggle.click() })
  await h.flush()
  const roomLine = h.container.querySelector('[data-room-id="room-1"] .omx-group-line')
  assert.ok(roomLine)
  const dt2 = createDragDataTransfer()
  await h.act(async () => { roomLine.dispatchEvent(makeDragEvent('dragstart', dt2)) })
  const noFolderTray = h.container.querySelector('[data-bot-no-folder="true"]')
  assert.ok(noFolderTray)
  await h.act(async () => { noFolderTray.dispatchEvent(makeDragEvent('dragover', dt2)) })
  await h.act(async () => { noFolderTray.dispatchEvent(makeDragEvent('drop', dt2)) })
  await h.flush()
  assert.deepEqual(calls.at(-1), { action: 'saveSection', id: 'sec-a', remove: ['room-1'] })

  // Drag sec-b before sec-a -> reorderSections ['sec-b', 'sec-a']
  secA.getBoundingClientRect = () => ({ top: 100, bottom: 180, height: 80, left: 0, right: 260, width: 260 })
  const dt3 = createDragDataTransfer()
  dt3.setData('application/x-omnimux-sidebar', JSON.stringify({ kind: 'section', id: 'sec-b' }))
  await h.act(async () => { secA.dispatchEvent(makeDragEvent('dragover', dt3, { clientY: 110 })) })
  await h.act(async () => { secA.dispatchEvent(makeDragEvent('drop', dt3, { clientY: 110 })) })
  await h.flush()
  assert.deepEqual(calls.at(-1), { action: 'reorderSections', ids: ['sec-b', 'sec-a'] })
})

test('Wave 1: Waiting button ignores focus auto-open, hover does not steal focus, click traps Tab and restores on Escape', async t => {
  const h = mountDom(t)
  const snapshot = baseSnapshot({
    waiting: {
      'bot-lead': {
        waits: [{ id: 'w-1', kind: 'approval', title: 'Run check', sessionId: 's-lead', since: Date.now() - 5000 }],
      },
    },
  })

  await h.act(async () => {
    h.root.render(h.React.createElement(h.ui.BotTree, {
      t: h.t,
      wide: true,
      expandSidebar() {},
      useBots: h.createHook(snapshot),
      usePanelInfo: h.createHook({ activePanelId: null }),
      botsClient: {},
      useSessions: h.createHook({ ids: ['s-lead'], byId: { 's-lead': { retainedBy: { mainView: 1 } } } }),
      useWorkspaces: h.createHook({ items: [{ workspaceId: 'ws-1', title: 'Main Workspace' }] }),
      useSessionStatus: h.createHook(new Map()),
      run: async () => ({}),
      refresh() {},
      openSession() {},
      openRoom() {},
    }))
  })
  await h.flush()

  const waitBtn = h.container.querySelector('[data-omx-waiting-trigger="bot-lead"]')
  assert.ok(waitBtn)

  // Focus does NOT auto-open popover
  await h.act(async () => { waitBtn.focus() })
  await h.flush()
  assert.equal(h.doc.body.querySelector('.omx-waiting-popover'), null)

  // Pointer hover opens WITHOUT stealing focus
  const otherBtn = h.container.querySelector('[data-bot-id="bot-qa"] button.omx-bot-session')
  await h.act(async () => { otherBtn.focus() })
  await h.act(async () => {
    waitBtn.dispatchEvent(new h.dom.window.MouseEvent('mouseover', { bubbles: true }))
  })
  await h.flush()
  assert.ok(h.doc.body.querySelector('.omx-waiting-popover'))
  assert.equal(h.doc.activeElement, otherBtn)

  // Clicking a hover-opened popover pins and focuses inside instead of closing it
  await h.act(async () => { waitBtn.click() })
  await h.flush()
  const pop = h.doc.body.querySelector('.omx-waiting-popover')
  assert.ok(pop)
  assert.ok(pop.contains(h.doc.activeElement))
  const buttons = [...pop.querySelectorAll('button')]
  assert.ok(buttons.length >= 2)
  await h.act(async () => { buttons.at(-1).focus() })
  await h.act(async () => { h.dispatchKey(buttons.at(-1), 'Tab') })
  assert.equal(h.doc.activeElement, buttons[0])

  await h.act(async () => { h.dispatchKey(buttons[0], 'Escape') })
  await h.flush()
  assert.equal(h.doc.body.querySelector('.omx-waiting-popover'), null)
  assert.equal(h.doc.activeElement, waitBtn)
})

test('Wave 1: AttentionInbox uses Tabs, traps Tab focus, and ApprovalRejectEditor guards IME', async t => {
  const h = mountDom(t)
  const resolved = []
  const triggerRef = { current: h.doc.createElement('button') }
  h.doc.body.appendChild(triggerRef.current)
  const botsById = new Map([['bot-lead', { id: 'bot-lead', name: '主编' }]])
  const items = [
    {
      kind: 'approval',
      key: 'app:1',
      id: 'app-1',
      botId: 'bot-lead',
      sessionId: 's-lead',
      answerable: true,
      raw: { id: 'app-1', toolName: 'bash', reason: 'Run deploy' },
    },
  ]

  await h.act(async () => {
    h.root.render(h.React.createElement(h.ui.AttentionInbox, {
      open: true,
      onClose() {},
      triggerRef,
      items,
      botsById,
      readOnly: false,
      botsClient: { resolveApproval: async (...args) => resolved.push(args) },
      openSession() {},
      openRoom() {},
      t: h.t,
    }))
  })
  await h.flush()

  const pop = h.doc.body.querySelector('.omx-attention-popover')
  assert.ok(pop)
  assert.ok(pop.querySelector('.omx-attention-filters [role="tablist"]'))
  assert.ok(pop.contains(h.doc.activeElement))

  // Tab trap cycles last -> first
  const focusables = [...pop.querySelectorAll('button:not([disabled])')]
  await h.act(async () => { focusables.at(-1).focus() })
  await h.act(async () => { h.dispatchKey(focusables.at(-1), 'Tab') })
  assert.equal(h.doc.activeElement, focusables[0])

  // Tab trap cycles last -> first even when filtered tab yields 0 items (skips tabIndex=-1 inactive tabs)
  const pausedTab = [...pop.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('需核验'))
  await h.act(async () => { pausedTab.click() })
  await h.flush()
  await h.act(async () => { pausedTab.focus() })
  await h.act(async () => { h.dispatchKey(pausedTab, 'Tab') })
  assert.equal(h.doc.activeElement, pop.querySelector('button[aria-label="关闭"]'))

  const allTab = [...pop.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('全部'))
  await h.act(async () => { allTab.click() })
  await h.flush()

  // IME Enter inside ApprovalRejectEditor does NOT submit
  const rejectBtn = [...pop.querySelectorAll('button')].find(b => b.textContent.trim() === '驳回')
  await h.act(async () => { rejectBtn.click() })
  await h.flush()
  const reasonInput = pop.querySelector('.omx-reject-editor input')
  await h.act(async () => { h.setInputValue(reasonInput, '测试驳回') })
  await h.act(async () => { h.dispatchKey(reasonInput, 'Enter', { isComposing: true }) })
  await h.act(async () => { h.dispatchKey(reasonInput, 'Enter', { keyCode: 229 }) })
  assert.equal(resolved.length, 0)
  await h.act(async () => { h.dispatchKey(reasonInput, 'Enter') })
  await h.flush()
  assert.equal(resolved.length, 1)
  assert.deepEqual(resolved[0], ['app-1', 'rejected', { reason: '测试驳回' }])
})

test('Wave 1: GroupChatView uses ApprovalRejectEditor with reason and clears open editor on room switch', async t => {
  const h = mountDom(t)
  const resolved = []
  const snapshot = baseSnapshot({
    rooms: [
      { id: 'room-1', name: '发布群', members: ['bot-lead', 'bot-dev'], createdAt: 100 },
      { id: 'room-2', name: '设计群', members: ['bot-lead', 'bot-dev'], createdAt: 101 },
    ],
    approvals: [
      { id: 'app-r1', roomId: 'room-1', botId: 'bot-dev', sessionId: 's-dev', toolName: 'bash', reason: 'Deploy room 1', answerable: true },
      { id: 'app-r2', roomId: 'room-2', botId: 'bot-dev', sessionId: 's-dev', toolName: 'bash', reason: 'Deploy room 2', answerable: true },
    ],
  })

  const renderRoom = async roomId => {
    await h.act(async () => {
      h.root.render(h.React.createElement(h.ui.GroupChatView, {
        useBots: h.createHook({ ...snapshot, activeRoomId: roomId }),
        botsClient: {
          readRoomRows: async () => ({ rows: [], hasMore: false }),
          resolveApproval: async (...args) => resolved.push(args),
        },
        closeRoom() {},
        t: h.t,
      }))
    })
    await h.flush()
  }

  await renderRoom('room-1')
  const rejectBtn = [...h.container.querySelectorAll('.omx-approval-card button')].find(b => b.textContent.trim() === '驳回')
  assert.ok(rejectBtn)
  await h.act(async () => { rejectBtn.click() })
  await h.flush()
  assert.ok(h.container.querySelector('.omx-reject-editor'))

  // Escape closes editor & restores focus to reject button
  await h.act(async () => { h.dispatchKey(h.container.querySelector('.omx-reject-editor input'), 'Escape') })
  await h.flush()
  assert.equal(h.container.querySelector('.omx-reject-editor'), null)
  assert.equal(h.doc.activeElement, rejectBtn)

  // Reopen, pick preset chip, switch room -> clears stale editor state
  await h.act(async () => { rejectBtn.click() })
  await h.flush()
  assert.ok(h.container.querySelector('.omx-reject-editor'))
  await renderRoom('room-2')
  assert.equal(h.container.querySelector('.omx-reject-editor'), null)

  // Switch back to room-2 approval, submit reason
  const r2Reject = [...h.container.querySelectorAll('.omx-approval-card button')].find(b => b.textContent.trim() === '驳回')
  await h.act(async () => { r2Reject.click() })
  await h.flush()
  const chip = [...h.container.querySelectorAll('.omx-reject-chip')][0]
  await h.act(async () => { chip.click() })
  await h.act(async () => {
    ;[...h.container.querySelectorAll('.omx-reject-editor button')].find(b => b.textContent.trim() === '确认驳回').click()
  })
  await h.flush()
  assert.equal(resolved.length, 1)
  assert.equal(resolved[0][0], 'app-r2')
  assert.equal(resolved[0][1], 'rejected')
  assert.ok(resolved[0][2]?.reason)
})

test('Wave 1: MentionInput tracks aria-activedescendant, guards IME, and inserts once on mouseDown + click', async t => {
  const h = mountDom(t)
  let draft = '@'
  let sent = 0
  const members = [{ id: 'bot-dev', name: '研发', role: 'Dev', color: 'blue' }]
  const mountInput = val => {
    draft = val
    h.root.render(h.React.createElement(h.ui.MentionInput, {
      value: draft,
      onChange: mountInput,
      onSend: () => { sent += 1 },
      members,
      t: h.t,
    }))
  }
  const renderInput = async val => {
    await h.act(async () => { mountInput(val) })
    await h.flush()
  }

  await renderInput('@')
  const ta = h.container.querySelector('textarea.omx-room-textarea')
  assert.ok(ta)
  ta.setSelectionRange(1, 1)
  await h.act(async () => { ta.click() })
  await h.flush()

  const listbox = h.doc.body.querySelector('.omx-mention-popover')
  assert.ok(listbox)
  const activeId0 = ta.getAttribute('aria-activedescendant')
  assert.ok(activeId0)
  assert.ok([...listbox.querySelectorAll('[role="option"]')].some(el => el.id === activeId0))

  await h.act(async () => { h.dispatchKey(ta, 'ArrowDown') })
  const activeId1 = ta.getAttribute('aria-activedescendant')
  assert.notEqual(activeId1, activeId0)

  // IME Enter does not accept option or send
  await h.act(async () => { h.dispatchKey(ta, 'Enter', { isComposing: true }) })
  await h.act(async () => { h.dispatchKey(ta, 'Tab', { keyCode: 229 }) })
  assert.equal(draft, '@')
  assert.equal(sent, 0)

  // mouseDown + click inserts exactly once
  const opt = listbox.querySelectorAll('[role="option"]')[1]
  await h.act(async () => {
    opt.dispatchEvent(new h.dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    opt.click()
  })
  await h.flush()
  assert.equal(draft, '@研发 ')
})

test('Wave 1: MemoryPanel move menu supports keyboard roving focus and Escape restore', async t => {
  const h = mountDom(t)
  const memoryView = {
    keys: { own: 'bot:bot-lead', team: 'team' },
    places: [
      { kind: 'bot', key: 'bot:bot-lead', name: '主编' },
      { kind: 'bot', key: 'bot:bot-dev', name: '研发' },
      { kind: 'group', key: 'group:room-1', name: '发布群' },
    ],
    summaries: { own: '', team: '' },
    always: { own: [], team: [] },
    counts: { own: 1, team: 0 },
    entries: [{ id: 'm-1', scope: 'own', text: '偏好简体中文', always: false, pinned: false, updatedAt: 100 }],
  }

  await h.act(async () => {
    h.root.render(h.React.createElement(h.ui.MemoryPanel, {
      owner: { botId: 'bot-lead', name: '主编' },
      botsClient: {
        readMemoryView: async () => memoryView,
      },
      t: h.t,
    }))
  })
  await h.flush()

  const entriesTab = [...h.container.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('条目'))
  assert.ok(entriesTab, `Expected entries tab in: ${h.container.innerHTML}`)
  await h.act(async () => { entriesTab.click() })
  await h.flush()

  const moveBtn = h.container.querySelector('button[aria-label="移动至"]')
  assert.ok(moveBtn)
  await h.act(async () => { moveBtn.click() })
  await h.flush()

  const moveMenu = h.doc.body.querySelector('.omx-mem-move-menu')
  assert.ok(moveMenu)
  const items = [...moveMenu.querySelectorAll('button:not([disabled])')]
  assert.ok(items.length >= 2)
  assert.equal(h.doc.activeElement, items[0])

  await h.act(async () => { h.dispatchKey(items[0], 'ArrowDown') })
  assert.equal(h.doc.activeElement, items[1])

  await h.act(async () => { h.dispatchKey(items[1], 'ArrowUp') })
  assert.equal(h.doc.activeElement, items[0])

  await h.act(async () => { h.dispatchKey(items[0], 'Escape') })
  await h.flush()
  assert.equal(h.doc.body.querySelector('.omx-mem-move-menu'), null)
  assert.equal(h.doc.activeElement, moveBtn)
})

test('Wave 1: styles.css and locales enforce DESIGN.md v3.0 material, corner-shape, hit areas, focus rings, and zero middots', () => {
  const css = readFileSync(join(here, 'styles.css'), 'utf8')

  assert.equal(/background:\s*var\(--dsw-alias-bg-layer-1\)/.test(css), false, 'cards/trays must use --dsw-alias-card-fill')
  const popoverSelectors = [
    '.omx-task-popover',
    '.omx-bot-create-menu',
    '.omx-mention-popover',
    '.omx-mem-move-menu',
    '.omx-attention-popover',
    '.omx-waiting-popover',
  ]
  for (const sel of popoverSelectors) {
    const re = new RegExp(`${sel.replace('.', '\\.')}\\s*\\{[^}]*background:\\s*var\\(--dsw-alias-bg-layer-2,\\s*var\\(--dsw-alias-bg-base\\)\\)`, 's')
    assert.match(css, re, `${sel} must use opaque --dsw-alias-bg-layer-2 with --dsw-alias-bg-base fallback`)
  }
  assert.match(
    css,
    /\.omx-worker-dock-popover\s*\{[^}]*background:\s*var\(--dsw-alias-bg-layer-2,\s*var\(--dsw-alias-bg-base\)\)/s,
    '.omx-worker-dock-popover must use opaque --dsw-alias-bg-layer-2 with --dsw-alias-bg-base fallback',
  )
  assert.match(css, /\.omx-bot-section-toggle\s*\{[^}]*min-height:\s*28px;/s)
  assert.match(css, /\.omx-bot-swatch::after\s*\{[^}]*inset:\s*-6px;/s)
  assert.match(css, /\.omx-bot-ctx-swatch::after\s*\{[^}]*inset:\s*-6px;/s)
  assert.match(css, /corner-shape:\s*round;/)
  assert.match(css, /--omnimux-accent-ring/)
  assert.equal(/transition:\s*all\b/.test(css), false)
  assert.equal(/transition:\s*opacity\s+(?:100ms|0\.15s)/.test(css), false)
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(css), false, 'styles.css must contain zero bare Hex/rgba literals')
  assert.equal([...Object.values(zh), ...Object.values(en)].some((v) => String(v).includes('·')), false, 'locales must not use middot separators')
})
