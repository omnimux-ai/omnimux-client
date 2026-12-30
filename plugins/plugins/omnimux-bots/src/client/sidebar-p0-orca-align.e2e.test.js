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

function setControlledInputValue(win, input, value) {
  const desc = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')
  desc.set.call(input, value)
  input.dispatchEvent(new win.Event('input', { bubbles: true }))
}

function makeDragDataTransfer() {
  const map = new Map()
  return {
    setData(k, v) { map.set(k, v) },
    getData(k) { return map.get(k) || '' },
    effectAllowed: '',
    dropEffect: '',
  }
}

test('P0 Orca alignment: empty state hides orphan sections, Skip/Restore clears stale toast, and wheel/scroll listeners survive hide-restore', async t => {
  const { dom, React, root, mod } = mountSidebar(t)
  const doc = dom.window.document
  const tr = makeTranslator(mod.zh)

  const renderTree = snap => React.act(async () => {
    root.render(React.createElement(mod.BotTree, {
      t: tr,
      wide: true,
      expandSidebar() {},
      useBots: fn => fn(snap),
      useSessions: fn => fn({ ids: ['s-main'], byId: { 's-main': { retainedBy: { mainView: 1 } } } }),
      useWorkspaces: fn => fn({ items: [{ workspaceId: 'ws-1', title: 'Workspace' }] }),
      useSessionStatus: fn => fn(new Map()),
      run: async () => ({ ok: true }),
      refresh() {},
      openSession() {},
      openRoom() {},
      createGroup: async () => ({}),
      updateGroup: async (roomId, patch) => ({ id: roomId, ...patch }),
    }))
  })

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
  assert.match(doc.querySelector('.omx-bot-toast')?.textContent ?? '', /已隐藏 Bots 栏/)

  const restoreBtn = [...doc.querySelectorAll('.omx-bots-hidden-fallback button')].find(el => el.textContent.trim() === '开启 Bots 栏')
  assert.ok(restoreBtn)
  await React.act(async () => { restoreBtn.click() })
  assert.equal(doc.querySelector('.omx-bots-tree-stack')?.getAttribute('data-omnimux-bots-hidden'), 'false')
  assert.equal(doc.querySelector('.omx-bot-toast'), null, 'restoring Bots must clear stale hidden toast')

  // Verify native wheel listener is re-attached after Hide -> Restore when scroller overflows
  const scroller = doc.querySelector('.omx-bots-scroll')
  assert.ok(scroller)
  Object.defineProperty(scroller, 'scrollHeight', { value: 420, configurable: true })
  Object.defineProperty(scroller, 'clientHeight', { value: 180, configurable: true })
  let bubbledToParent = 0
  scroller.parentElement.addEventListener('wheel', () => { bubbledToParent += 1 })
  scroller.dispatchEvent(new dom.window.Event('wheel', { bubbles: true }))
  assert.equal(bubbledToParent, 0, 'overflowing Bots scroller must stop wheel propagation after restore')
})

test('P0 Orca alignment: Bot/Group inline rename covers right-click, F2, IME guard, empty cancel, Escape focus restore, maxLength 60, and updateGroup errors', async t => {
  const { dom, React, root, mod } = mountSidebar(t)
  const doc = dom.window.document
  const tr = makeTranslator(mod.zh)
  const calls = []
  const groupRenames = []
  let failNextGroupRename = false

  const populated = {
    phase: 'ready',
    bots: [
      { id: 'b-main', name: '主 Bot', role: '统筹', color: 'orange', sectionId: 'sec-test', sessionId: 's-main', tasks: [] },
      { id: 'b-wait', name: '社媒研究员', role: '研究', color: 'green', sectionId: 'sec-test', sessionId: 's-wait', tasks: [] },
    ],
    mainBotIds: ['b-main'],
    sections: [{ id: 'sec-test', name: '测试', color: 'blue', order: 0 }],
    rooms: [{ id: 'r-social', name: '社媒运营团队', sectionId: 'sec-test', members: ['b-main', 'b-wait'] }],
    roomRows: [],
    privateArchives: [],
    approvals: [{ id: 'ap-1', botId: 'b-wait', sessionId: 's-wait', toolName: 'bash', reason: '审批' }],
    pausedWorks: [],
    waiting: {},
    botActivity: {},
  }

  await React.act(async () => {
    root.render(React.createElement(mod.BotTree, {
      t: tr,
      wide: true,
      expandSidebar() {},
      useBots: fn => fn(populated),
      useSessions: fn => fn({ ids: ['s-main'], byId: { 's-main': { retainedBy: { mainView: 1 } } } }),
      useWorkspaces: fn => fn({ items: [{ workspaceId: 'ws-1', title: 'Workspace' }] }),
      useSessionStatus: fn => fn(new Map()),
      run: async payload => { calls.push(payload); return { ok: true } },
      refresh() {},
      openSession() {},
      openRoom() {},
      createGroup: async () => ({}),
      updateGroup: async (roomId, patch) => {
        if (failNextGroupRename) {
          const err = new Error('boom')
          err.code = 'groupRenameFailed'
          throw err
        }
        groupRenames.push({ roomId, patch })
        return { id: roomId, ...patch }
      },
    }))
  })

  const findInlineRename = () => doc.querySelector('input.omx-bot-inline-rename-input, .omx-bot-inline-rename-input input')

  // Bot right-click rename: suppresses hover card, disables drag, ignores IME Enter, commits real Enter
  const waitLine = doc.querySelector('.omx-bot-line button[data-bot-id="b-wait"]').closest('.omx-bot-line')
  await React.act(async () => {
    waitLine.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 80 }))
  })
  const firstMenuItem = doc.querySelector('.omx-bot-context-menu [role="menuitem"]')
  assert.match(firstMenuItem.textContent, /重命名/)
  await React.act(async () => { firstMenuItem.click() })
  const renameInput = findInlineRename()
  assert.ok(renameInput)
  assert.equal(doc.querySelector('.omx-bot-hover-popover'), null)
  assert.equal(waitLine.getAttribute('draggable'), 'false')
  await React.act(async () => {
    setControlledInputValue(dom.window, renameInput, '拼音候选')
    const imeEv = new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    Object.defineProperty(imeEv, 'isComposing', { value: true })
    renameInput.dispatchEvent(imeEv)
  })
  assert.equal(calls.length, 0, 'IME Enter must not commit inline rename')
  await React.act(async () => {
    setControlledInputValue(dom.window, renameInput, '竞品研究员')
    renameInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  assert.ok(calls.some(c => c.action === 'updateBot' && c.botId === 'b-wait' && c.name === '竞品研究员'))

  // Empty commit cancels without calling updateBot
  const callsBeforeEmpty = calls.length
  const waitBtn = doc.querySelector('button[data-row-kind="bot"][data-bot-id="b-wait"]')
  await React.act(async () => {
    waitBtn.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F2', bubbles: true }))
  })
  const emptyInput = findInlineRename()
  await React.act(async () => {
    setControlledInputValue(dom.window, emptyInput, '   ')
    emptyInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  assert.equal(calls.length, callsBeforeEmpty, 'whitespace-only rename must not commit')

  // Group F2 inline rename: maxLength 60, Escape cancels and restores focus, Enter commits, errors expose CommandError
  const groupBtn = doc.querySelector('button[data-row-kind="group"][data-room-id="r-social"]')
  await React.act(async () => {
    groupBtn.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F2', bubbles: true }))
  })
  const grpInput = findInlineRename()
  assert.ok(grpInput)
  assert.equal(grpInput.getAttribute('maxlength'), '60')
  await React.act(async () => {
    setControlledInputValue(dom.window, grpInput, '取消的群名')
    grpInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  assert.equal(groupRenames.length, 0)
  assert.equal(doc.activeElement?.getAttribute('data-room-id'), 'r-social', 'Escape must restore focus to group row')

  const groupBtnAgain = doc.querySelector('button[data-row-kind="group"][data-room-id="r-social"]')
  await React.act(async () => {
    groupBtnAgain.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F2', bubbles: true }))
  })
  const grpInput2 = findInlineRename()
  await React.act(async () => {
    setControlledInputValue(dom.window, grpInput2, '核心运营群')
    grpInput2.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  assert.deepEqual(groupRenames, [{ roomId: 'r-social', patch: { name: '核心运营群' } }])

  failNextGroupRename = true
  const groupBtnErr = doc.querySelector('button[data-row-kind="group"][data-room-id="r-social"]')
  await React.act(async () => {
    groupBtnErr.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F2', bubbles: true }))
  })
  const grpInputErr = findInlineRename()
  await React.act(async () => {
    setControlledInputValue(dom.window, grpInputErr, '报错群名')
    grpInputErr.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  assert.ok(doc.querySelector('[role="alert"]'), 'rejected updateGroup must surface inline error')
})

test('P0 Orca alignment: collapse-all, options menu keyboard navigation & focus stability, task-only filter keeps sections, filter-empty, and cross-section drag undo', async t => {
  const { dom, React, root, mod } = mountSidebar(t)
  const doc = dom.window.document
  const tr = makeTranslator(mod.zh)
  const calls = []
  const now = Date.now()

  const snap = {
    phase: 'ready',
    bots: [
      {
        id: 'b-main', name: '主 Bot', role: '统筹', color: 'orange', sectionId: 'sec-a', sessionId: 's-main',
        tasks: [
          { id: 't-run', title: '进行中任务', sessionId: 's-run', status: 'running' },
          { id: 't-done', title: '已完成任务', sessionId: 's-done', status: 'done' },
        ],
      },
      { id: 'b-idle', name: '视觉制作', role: '视觉', color: 'blue', sectionId: 'sec-a', sessionId: 's-idle', tasks: [] },
      { id: 'b-wait', name: '社媒研究员', role: '研究', color: 'green', sectionId: 'sec-b', sessionId: 's-wait', tasks: [] },
    ],
    mainBotIds: ['b-main'],
    sections: [
      { id: 'sec-a', name: '组 A', color: 'blue', order: 0 },
      { id: 'sec-b', name: '组 B', color: 'green', order: 1 },
    ],
    rooms: [{ id: 'r-social', name: '社媒运营团队', sectionId: 'sec-a', members: ['b-main', 'b-wait'] }],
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

  const renderTree = (currentSnap = snap) => React.act(async () => {
    root.render(React.createElement(mod.BotTree, {
      t: tr,
      wide: true,
      expandSidebar() {},
      useBots: fn => fn(currentSnap),
      useSessions: fn => fn({ ids: ['s-main'], byId: { 's-main': { retainedBy: { mainView: 1 } } } }),
      useWorkspaces: fn => fn({ items: [{ workspaceId: 'ws-1', title: 'Workspace' }] }),
      useSessionStatus: fn => fn(new Map()),
      run: async payload => { calls.push(payload); return { ok: true } },
      refresh() {},
      openSession() {},
      openRoom() {},
      createGroup: async () => ({}),
      updateGroup: async (roomId, patch) => ({ id: roomId, ...patch }),
    }))
  })

  await renderTree()

  // Collapse all -> Expand all
  const collapseAllBtn = doc.querySelector('[data-omx-collapse-all="true"]')
  assert.ok(collapseAllBtn)
  await React.act(async () => { collapseAllBtn.click() })
  assert.equal(collapseAllBtn.getAttribute('aria-label'), '全部展开')
  assert.equal([...doc.querySelectorAll('.omx-bot-children')].filter(el => !el.parentElement.hasAttribute('hidden')).length, 0)
  await React.act(async () => { collapseAllBtn.click() })
  assert.equal(collapseAllBtn.getAttribute('aria-label'), '全部折叠')
  assert.equal([...doc.querySelectorAll('.omx-bot-children')].filter(el => !el.parentElement.hasAttribute('hidden')).length, 3)

  // Options menu ArrowDown walks across menuitemradio items and parent re-render does not steal focus
  const optionsToggle = doc.querySelector('[data-omx-options-toggle="true"]')
  await React.act(async () => { optionsToggle.click() })
  const optionsMenu = doc.querySelector('.omx-bot-options-menu')
  assert.ok(optionsMenu)
  const radios = [...optionsMenu.querySelectorAll('[role="menuitemradio"]')]
  assert.equal(radios.length, 4)
  assert.equal(doc.activeElement === radios[0], true, `initial focus must land on first menuitemradio (got "${doc.activeElement?.textContent}")`)
  await React.act(async () => {
    optionsMenu.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  })
  assert.equal(doc.activeElement === radios[1], true, `ArrowDown must advance focus across menuitemradio items (got "${doc.activeElement?.textContent}", expected "${radios[1].textContent}")`)
  await renderTree({ ...snap })
  assert.equal(doc.activeElement === radios[1], true, `parent re-render must not reset menu focus back to first item (got "${doc.activeElement?.textContent}")`)

  // Toggling hideIdleTasks keeps options menu open, hides done task, keeps both sections visible
  const hideTasksBtn = [...optionsMenu.querySelectorAll('[role="menuitemcheckbox"]')].find(el => el.textContent.includes('隐藏已结束任务'))
  await React.act(async () => { hideTasksBtn.click() })
  assert.ok(doc.querySelector('.omx-bot-options-menu'))
  const taskNames = () => [...doc.querySelectorAll('.omx-bot-children .omx-bot-session .omx-bot-row-name')].map(el => el.textContent)
  assert.equal(taskNames().includes('已完成任务'), false)
  assert.equal(taskNames().includes('进行中任务'), true)
  assert.equal(doc.querySelectorAll('.omx-bot-section-block').length, 2)

  // Toggling hideIdleBots hides b-idle and shows partial-hidden hint
  const hideIdleBtn = [...doc.querySelectorAll('.omx-bot-options-menu [role="menuitemcheckbox"]')].find(el => el.textContent.includes('隐藏空闲 Bot'))
  await React.act(async () => { hideIdleBtn.click() })
  assert.equal(doc.querySelector('button[data-bot-id="b-idle"]'), null)
  assert.match(doc.querySelector('.omx-bot-filter-hint')?.textContent ?? '', /已隐藏 1 个 Bot/)

  // Clear filters restores b-idle
  const clearBtn = [...doc.querySelectorAll('.omx-bot-options-menu [role="menuitem"]')].find(el => el.textContent.includes('清除筛选'))
  await React.act(async () => { clearBtn.click() })
  assert.ok(doc.querySelector('button[data-bot-id="b-idle"]'))

  // Ensure options menu is open before dragging so toggle-before-undo avoids extra act delay
  if (!doc.querySelector('.omx-bot-options-menu')) {
    await React.act(async () => { doc.querySelector('[data-omx-options-toggle="true"]').click() })
  }
  const srcLine = doc.querySelector('button[data-bot-id="b-idle"]').closest('.omx-bot-line')
  const dstWrap = doc.querySelector('.omx-bot-row-wrap[data-bot-id="b-wait"]')
  const dt = makeDragDataTransfer()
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
  assert.ok(calls.some(c => c.action === 'setFlags' && c.botId === 'b-idle' && c.sectionId === 'sec-b'), 'cross-section drop must move bot to sec-b')
  assert.match(doc.querySelector('.omx-bot-toast')?.textContent ?? '', /已切换为手动排序/)

  // Toggle hideIdleTasks while toast is visible, then undo in the same act batch: must preserve hideIdleTasks AND roll back sectionId to sec-a
  let hideTasksAgain
  let undoBtn
  await React.act(async () => {
    hideTasksAgain = [...doc.querySelectorAll('.omx-bot-options-menu [role="menuitemcheckbox"]')].find(el => el.textContent.includes('隐藏已结束任务'))
    assert.ok(hideTasksAgain)
    hideTasksAgain.click()
    undoBtn = doc.querySelector('.omx-bot-toast-action')
    assert.ok(undoBtn)
    undoBtn.click()
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
  })
  assert.ok(calls.some(c => c.action === 'setFlags' && c.botId === 'b-idle' && c.sectionId === 'sec-a'), 'Undo must restore previous sectionId even with stale closure')
  const hideTasksAfterUndo = [...doc.querySelectorAll('.omx-bot-options-menu [role="menuitemcheckbox"]')].find(el => el.textContent.includes('隐藏已结束任务'))
  assert.equal(hideTasksAfterUndo?.getAttribute('aria-checked'), 'true', 'Undo must preserve filter toggles changed after drop')
})

test('P0 Orca alignment: idle-only filter-empty card restores rows and in-flight cross-section drop Undo waits for move settlement', async t => {
  const { dom, React, root, mod } = mountSidebar(t)
  const doc = dom.window.document
  const tr = makeTranslator(mod.zh)

  // 1. Idle-bots-only snapshot: hiding idle bots shows filter-empty instead of onboarding card
  const idleOnlySnap = {
    phase: 'ready',
    bots: [
      { id: 'b-idle-1', name: '空闲甲', role: '助手', color: 'blue', sessionId: 's-idle-1', tasks: [] },
      { id: 'b-idle-2', name: '空闲乙', role: '助手', color: 'green', sessionId: 's-idle-2', tasks: [] },
    ],
    mainBotIds: [],
    sections: [],
    rooms: [],
    roomRows: [],
    privateArchives: [],
    approvals: [],
    pausedWorks: [],
    waiting: {},
    botActivity: {},
  }
  await React.act(async () => {
    root.render(React.createElement(mod.BotTree, {
      t: tr,
      wide: true,
      expandSidebar() {},
      useBots: fn => fn(idleOnlySnap),
      useSessions: fn => fn({ ids: [], byId: {} }),
      useWorkspaces: fn => fn({ items: [{ workspaceId: 'ws-1', title: 'Workspace' }] }),
      useSessionStatus: fn => fn(new Map()),
      run: async () => ({ ok: true }),
      refresh() {},
      openSession() {},
      openRoom() {},
      createGroup: async () => ({}),
      updateGroup: async (roomId, patch) => ({ id: roomId, ...patch }),
    }))
  })

  await React.act(async () => { doc.querySelector('[data-omx-options-toggle="true"]').click() })
  const hideIdleBtn = [...doc.querySelectorAll('.omx-bot-options-menu [role="menuitemcheckbox"]')].find(el => el.textContent.includes('隐藏空闲 Bot'))
  assert.ok(hideIdleBtn)
  await React.act(async () => { hideIdleBtn.click() })
  assert.ok(doc.querySelector('.omx-bot-filter-empty'), 'filter-empty card must render when all rows are hidden by filter')
  assert.equal(doc.querySelector('.omx-bot-onboard-card'), null, 'filter-empty must not fall back to onboarding card')

  const clearEmptyBtn = doc.querySelector('.omx-bot-filter-empty button')
  assert.ok(clearEmptyBtn)
  await React.act(async () => { clearEmptyBtn.click() })
  assert.equal(doc.querySelector('.omx-bot-filter-empty'), null)
  assert.equal(doc.querySelectorAll('button[data-row-kind="bot"]').length, 2)

  // 2. In-flight cross-section drop: clicking Undo before drop IPC resolves must still dispatch rollback setFlags
  const calls = []
  let resolveDropMove
  const inFlightSnap = {
    phase: 'ready',
    bots: [
      { id: 'b-src', name: '源 Bot', role: '助手', color: 'blue', sectionId: 'sec-a', sessionId: 's-src', tasks: [] },
      { id: 'b-dst', name: '目标 Bot', role: '助手', color: 'green', sectionId: 'sec-b', sessionId: 's-dst', tasks: [] },
    ],
    mainBotIds: [],
    sections: [
      { id: 'sec-a', name: '组 A', color: 'blue', order: 0 },
      { id: 'sec-b', name: '组 B', color: 'green', order: 1 },
    ],
    rooms: [],
    roomRows: [],
    privateArchives: [],
    approvals: [],
    pausedWorks: [],
    waiting: {},
    botActivity: {
      'b-src': { lastActivityAt: 10 },
      'b-dst': { lastActivityAt: 100, runningTaskCount: 1 },
    },
  }
  await React.act(async () => {
    root.render(React.createElement(mod.BotTree, {
      t: tr,
      wide: true,
      expandSidebar() {},
      useBots: fn => fn(inFlightSnap),
      useSessions: fn => fn({ ids: [], byId: {} }),
      useWorkspaces: fn => fn({ items: [{ workspaceId: 'ws-1', title: 'Workspace' }] }),
      useSessionStatus: fn => fn(new Map()),
      run: payload => {
        calls.push(payload)
        if (payload.action === 'setFlags' && payload.sectionId === 'sec-b') {
          return new Promise(resolve => { resolveDropMove = () => resolve({ ok: true }) })
        }
        return Promise.resolve({ ok: true })
      },
      refresh() {},
      openSession() {},
      openRoom() {},
      createGroup: async () => ({}),
      updateGroup: async (roomId, patch) => ({ id: roomId, ...patch }),
    }))
  })

  const srcLine = doc.querySelector('button[data-bot-id="b-src"]').closest('.omx-bot-line')
  const dstWrap = doc.querySelector('.omx-bot-row-wrap[data-bot-id="b-dst"]')
  const dt = makeDragDataTransfer()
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
  assert.equal(typeof resolveDropMove, 'function', 'initial drop setFlags request must be in flight')
  await React.act(async () => {
    const undoBtn = doc.querySelector('.omx-bot-toast-action')
    assert.ok(undoBtn)
    undoBtn.click()
    for (let i = 0; i < 4; i += 1) await Promise.resolve()
  })
  assert.deepEqual(
    calls.filter(c => c.action === 'setFlags' && c.botId === 'b-src').map(c => c.sectionId),
    ['sec-b'],
    'Undo rollback must not fire before the in-flight forward move settles',
  )
  await React.act(async () => {
    resolveDropMove()
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
  })
  assert.deepEqual(
    calls.filter(c => c.action === 'setFlags' && c.botId === 'b-src').map(c => c.sectionId),
    ['sec-b', 'sec-a'],
    'Undo rollback setFlags must fire exactly once after in-flight drop succeeds',
  )

  // 3. Rejected forward cross-section drop: Undo must NOT dispatch a rollback setFlags
  const failedCalls = []
  await React.act(async () => {
    root.render(React.createElement(mod.BotTree, {
      t: tr,
      wide: true,
      expandSidebar() {},
      useBots: fn => fn(inFlightSnap),
      useSessions: fn => fn({ ids: [], byId: {} }),
      useWorkspaces: fn => fn({ items: [{ workspaceId: 'ws-1', title: 'Workspace' }] }),
      useSessionStatus: fn => fn(new Map()),
      run: async payload => {
        failedCalls.push(payload)
        const err = new Error('conflict')
        err.code = 'conflict'
        throw err
      },
      refresh() {},
      openSession() {},
      openRoom() {},
      createGroup: async () => ({}),
      updateGroup: async (roomId, patch) => ({ id: roomId, ...patch }),
    }))
  })
  const srcLineFail = doc.querySelector('button[data-bot-id="b-src"]').closest('.omx-bot-line')
  const dstWrapFail = doc.querySelector('.omx-bot-row-wrap[data-bot-id="b-dst"]')
  const dtFail = makeDragDataTransfer()
  const makeDragFail = (type, init = {}) => {
    const ev = new dom.window.Event(type, { bubbles: true, cancelable: true })
    ev.dataTransfer = dtFail
    ev.clientY = init.clientY ?? 0
    return ev
  }
  await React.act(async () => {
    srcLineFail.dispatchEvent(makeDragFail('dragstart'))
    dstWrapFail.dispatchEvent(makeDragFail('dragover', { clientY: 0 }))
    dstWrapFail.dispatchEvent(makeDragFail('drop', { clientY: 0 }))
    srcLineFail.dispatchEvent(makeDragFail('dragend'))
  })
  await React.act(async () => {
    const undoBtn = doc.querySelector('.omx-bot-toast-action')
    assert.ok(undoBtn)
    undoBtn.click()
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
  })
  assert.deepEqual(
    failedCalls.filter(c => c.action === 'setFlags' && c.botId === 'b-src').map(c => c.sectionId),
    ['sec-b'],
    'Undo must not dispatch rollback when forward move failed',
  )
})
