/**
 * Wave 2 Apple HIG / Hybrid Inspector E2E tests for OmniMux Bots client UI.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInThisContext } from 'node:vm'
import * as esbuild from 'esbuild'
import { zh, en } from './locales.js'
import { JSDOM } from 'jsdom'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { parseInput } from '../host/state.js'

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
        export { createBotClient, delegationsForRoom } from './store.js'
        export { BotTree } from './tree.jsx'
        export { SidebarContextMenu } from './SidebarContextMenu.jsx'
        export { TaskActionDock } from './TaskHeaderBar.jsx'
        export { MemoryPanel } from './MemoryPanel.jsx'
        export { PermissionPicker, orderPermissionOptions, permissionPresetDescription } from './PermissionPicker.jsx'
        export { BotInspector } from './inspector.jsx'
        export { GroupDrawer } from './GroupDrawer.jsx'
        export { LocalAgentsPanel } from './LocalAgentsPanel.jsx'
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

  const flush = async (ms = 16) => {
    await act(async () => {
      await new Promise(r => setTimeout(r, ms))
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

  return { dom, doc: dom.window.document, ui, React, act, root, container, t: tFn, flush, setInputValue, dispatchKey, createHook }
}

const SAMPLE_CATALOGS = {
  models: [
    { ref: 'deepseek/deepseek-chat', name: 'DeepSeek Chat', label: 'DeepSeek Chat', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } },
    { ref: 'deepseek/deepseek-reasoner', name: 'DeepSeek Reasoner', label: 'DeepSeek Reasoner', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
    { ref: 'local-claude-code/sonnet', name: 'Claude Code Sonnet', label: 'Claude Code Sonnet', isLocal: true, reasoning: { efforts: [] } },
  ],
  agentPresets: [],
  permissions: {
    defaultPreset: 'ask',
    defaultPresetName: 'Ask',
    options: [
      { value: 'read-only', name: 'Read only' },
      { value: 'ask', name: 'Ask', description: 'Prompt before mutations' },
      { value: 'workspace-write', name: 'Workspace write' },
      { value: 'review', name: 'Review for me' },
      { value: 'danger-full-access', name: 'Full access', approval: 'never' },
    ],
  },
}

test('Wave 2: Wave 1 minor convergence (SidebarContextMenu ArrowRight/aria-expanded, TaskActionDock/Waiting click pin, IME Escape)', async t => {
  const h = mountDom(t)
  const triggerBtn = h.doc.createElement('button')
  triggerBtn.textContent = 'trigger'
  h.doc.body.appendChild(triggerBtn)

  // 1a. SidebarContextMenu readOnly aria-expanded="false" even after mouseEnter
  await h.act(async () => {
    h.root.render(h.React.createElement(h.ui.SidebarContextMenu, {
      menu: { kind: 'bot', id: 'b1', x: 80, y: 80, bot: { id: 'b1', name: 'Bot1', pinned: false }, triggerEl: triggerBtn },
      sections: [{ id: 's1', name: 'Sec 1', order: 0 }],
      readOnly: true,
      t: h.t,
      onClose: () => {},
    }))
  })
  await h.flush()
  const roMoveBtn = [...h.doc.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')]
    .find(el => el.textContent.includes('移至分组'))
  assert.equal(roMoveBtn.getAttribute('aria-expanded'), 'false')

  // 1b. ArrowRight focuses submenu item directly even when submenu already opened by hover
  await h.act(async () => {
    h.root.render(h.React.createElement(h.ui.SidebarContextMenu, {
      menu: { kind: 'bot', id: 'b2', x: 80, y: 80, bot: { id: 'b2', name: 'Bot2', pinned: false }, triggerEl: triggerBtn },
      sections: [{ id: 's1', name: 'Sec 1', order: 0 }],
      readOnly: false,
      t: h.t,
      onClose: () => {},
    }))
  })
  await h.flush()
  const moveBtn = [...h.doc.querySelectorAll('.omx-bot-context-menu [role="menuitem"]')]
    .find(el => el.textContent.includes('移至分组'))
  await h.act(async () => {
    moveBtn.dispatchEvent(new h.dom.window.MouseEvent('mouseover', { bubbles: true }))
  })
  await h.flush()
  assert.equal(moveBtn.getAttribute('aria-expanded'), 'true')
  moveBtn.focus()
  await h.act(async () => {
    h.dispatchKey(moveBtn, 'ArrowRight')
  })
  await h.flush()
  const submenu = h.doc.querySelector('.omx-bot-context-submenu')
  assert.ok(submenu)
  assert.equal(submenu.contains(h.doc.activeElement), true)

  // 2. TaskActionDock click pin stays open on mouseleave
  const dockSnap = {
    phase: 'ready',
    revision: 1,
    bots: [{ id: 'b1', name: 'Lead', sessionId: 's1', segments: [], tasks: [{ id: 't1', title: 'Task 1', status: 'running', sessionId: 's-t1' }] }],
    tasks: [{ id: 't1', botId: 'b1', title: 'Task 1', status: 'running', sessionId: 's-t1' }],
    works: [],
    pausedWorks: [],
    approvals: [],
    waiting: {},
    rooms: [],
    sections: [],
    mainBotIds: ['b1'],
    ownedSessionIds: ['s1', 's-t1'],
    blockedSessionIds: [],
  }
  await h.act(async () => {
    h.root.render(h.React.createElement(h.ui.TaskActionDock, {
      t: h.t,
      useBots: h.createHook(dockSnap),
      sessionId: 's1',
      openSession: () => {},
    }))
  })
  await h.flush()
  const dockPill = h.container.querySelector('.omx-task-dock-pill, .omx-task-dock-trigger, button')
  assert.ok(dockPill)
  await h.act(async () => { dockPill.click() })
  await h.flush()
  assert.ok(h.doc.querySelector('.omx-worker-dock-popover'))
  await h.act(async () => {
    dockPill.dispatchEvent(new h.dom.window.MouseEvent('mouseout', { bubbles: true }))
  })
  await h.flush(220)
  assert.ok(h.doc.querySelector('.omx-worker-dock-popover'))

  // 3. BotTree Waiting button click pin stays open on mouseleave & guards IME Escape
  const waitSnap = {
    phase: 'ready',
    revision: 1,
    bots: [{ id: 'b1', name: 'Lead', sessionId: 's1', segments: [], tasks: [] }],
    mainBotIds: ['b1'],
    sections: [],
    rooms: [],
    roomRows: [],
    privateArchives: [],
    ownedSessionIds: ['s1'],
    blockedSessionIds: [],
    approvals: [],
    pausedWorks: [],
    waiting: {
      b1: { waits: [{ id: 'w1', kind: 'work', to: 'Dev', since: Date.now() - 5000 }] },
    },
    botActivity: {},
    prefs: {},
  }
  const clientStub = {
    subscribe: () => () => {},
    getSnapshot: () => waitSnap,
    getActiveRoomId: () => undefined,
  }
  await h.act(async () => {
    h.root.render(h.React.createElement(h.ui.BotTree, {
      t: h.t,
      wide: true,
      expandSidebar() {},
      useBots: h.createHook(waitSnap),
      useSessions: h.createHook({ ids: ['s1'], byId: { s1: { retainedBy: { mainView: 1 } } } }),
      useWorkspaces: h.createHook({ items: [] }),
      useSessionStatus: h.createHook(new Map()),
      usePanelInfo: h.createHook({ activePanelId: null }),
      botsClient: clientStub,
      run: async () => ({ ok: true }),
      openSession: () => {},
      openRoom: () => {},
    }))
  })
  await h.flush()
  const waitBtn = h.container.querySelector('.omx-waiting-trigger, button[aria-haspopup="dialog"]')
  assert.ok(waitBtn)
  await h.act(async () => { waitBtn.click() })
  await h.flush()
  assert.ok(h.doc.querySelector('.omx-waiting-popover'))
  await h.act(async () => {
    waitBtn.dispatchEvent(new h.dom.window.MouseEvent('mouseout', { bubbles: true }))
  })
  await h.flush(220)
  assert.ok(h.doc.querySelector('.omx-waiting-popover'))
  await h.act(async () => {
    h.dispatchKey(h.doc.querySelector('.omx-waiting-popover'), 'Escape', { isComposing: true, keyCode: 229 })
  })
  await h.flush()
  assert.ok(h.doc.querySelector('.omx-waiting-popover'))
  await h.act(async () => {
    h.dispatchKey(h.doc.querySelector('.omx-waiting-popover'), 'Escape')
  })
  await h.flush()
  assert.equal(h.doc.querySelector('.omx-waiting-popover'), null)
  assert.equal(h.doc.activeElement, waitBtn)

  // 4. MemoryPanel moveMenu Escape guards IME
  const memView = {
    keys: { own: 'bot:b1', team: 'team' },
    places: [
      { kind: 'bot', key: 'bot:b1', name: 'Lead' },
      { kind: 'bot', key: 'bot:b2', name: 'Dev' },
      { kind: 'group', key: 'group:r1', name: 'Group' },
    ],
    summaries: { own: '', team: '' },
    always: { own: [], team: [] },
    counts: { own: 1, team: 0 },
    entries: [{ id: 'e1', text: 'Keep tone concise', scope: 'own', always: false, pinned: false, updatedAt: Date.now() }],
  }
  const memClient = {
    subscribe: () => () => {},
    getSnapshot: () => ({ readOnly: false }),
    readMemoryView: async () => memView,
  }
  await h.act(async () => {
    h.root.render(h.React.createElement(h.ui.MemoryPanel, {
      owner: { botId: 'b1', name: 'Lead' },
      botsClient: memClient,
      readOnly: false,
      prefs: {},
      t: h.t,
    }))
  })
  await h.flush(40)
  const entriesTab = [...h.container.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('条目'))
  assert.ok(entriesTab)
  await h.act(async () => { entriesTab.click() })
  await h.flush(30)
  const moveTrigger = h.container.querySelector('button[aria-label="移动至"]')
  assert.ok(moveTrigger)
  await h.act(async () => { moveTrigger.click() })
  await h.flush()
  const memMenu = h.doc.body.querySelector('.omx-mem-move-menu')
  assert.ok(memMenu)
  await h.act(async () => {
    h.dispatchKey(memMenu, 'Escape', { isComposing: true, keyCode: 229 })
  })
  await h.flush()
  assert.ok(h.doc.body.querySelector('.omx-mem-move-menu'))
  await h.act(async () => {
    h.dispatchKey(memMenu, 'Escape')
  })
  await h.flush()
  assert.equal(h.doc.body.querySelector('.omx-mem-move-menu'), null)
  assert.equal(h.doc.activeElement, moveTrigger)
})

test('Wave 2: PermissionPicker partitions safe/danger presets, disables never for private bots, and handles roving keys + IME Escape', async t => {
  const h = mountDom(t)
  const ordered = h.ui.orderPermissionOptions(SAMPLE_CATALOGS.permissions.options, { disableNever: true, t: h.t })
  assert.deepEqual(ordered.safe.map(i => i.value), ['read-only', 'ask', 'workspace-write', 'review'])
  assert.deepEqual(ordered.danger.map(i => i.value), ['danger-full-access'])
  assert.equal(ordered.danger[0].disabled, true)
  assert.equal(h.ui.permissionPresetDescription({ value: 'ask', description: 'Prompt before mutations' }, h.t), 'Prompt before mutations')

  const picked = []
  await h.act(async () => {
    h.root.render(h.React.createElement(h.ui.PermissionPicker, {
      'aria-label': '权限预设',
      value: '',
      permissionsCatalog: SAMPLE_CATALOGS.permissions,
      includeDefault: true,
      showResolvedDefault: true,
      disableNever: true,
      t: h.t,
      onChange: v => picked.push(v),
    }))
  })
  await h.flush()

  const trigger = h.container.querySelector('.omx-perm-trigger')
  assert.ok(trigger)
  assert.match(trigger.textContent, /跟随默认权限/)
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')

  await h.act(async () => { trigger.click() })
  await h.flush()
  const menu = h.doc.querySelector('.omx-perm-menu[role="menu"]')
  assert.ok(menu)
  assert.equal(menu.parentElement, h.doc.body)
  assert.ok(menu.querySelector('[role="separator"]'))
  assert.match(menu.textContent, /高风险预设/)
  assert.match(menu.textContent, /Prompt before mutations/)
  const dangerBtn = menu.querySelector('[data-value="danger-full-access"]')
  assert.ok(dangerBtn)
  assert.equal(dangerBtn.disabled, true)

  // IME Escape does not close
  await h.act(async () => { h.dispatchKey(menu, 'Escape', { isComposing: true, keyCode: 229 }) })
  await h.flush()
  assert.ok(h.doc.querySelector('.omx-perm-menu'))

  // Roving ArrowDown moves focus
  const beforeEl = h.doc.activeElement
  await h.act(async () => { h.dispatchKey(menu, 'ArrowDown') })
  assert.notEqual(h.doc.activeElement, beforeEl)

  // Normal Escape closes and restores focus to trigger
  await h.act(async () => { h.dispatchKey(menu, 'Escape') })
  await h.flush()
  assert.equal(h.doc.querySelector('.omx-perm-menu'), null)
  assert.equal(h.doc.activeElement, trigger)

  // Reopen via ArrowUp -> focuses last enabled item (review, since danger-full-access is disabled)
  await h.act(async () => {
    trigger.focus()
    h.dispatchKey(trigger, 'ArrowUp')
  })
  await h.flush()
  assert.equal(h.doc.activeElement?.getAttribute?.('data-value'), 'review')

  // Tab closes menu
  await h.act(async () => { h.dispatchKey(h.doc.querySelector('.omx-perm-menu'), 'Tab') })
  await h.flush()
  assert.equal(h.doc.querySelector('.omx-perm-menu'), null)

  // Reopen and pick ask
  await h.act(async () => { trigger.click() })
  await h.flush()
  const askItem = h.doc.querySelector('.omx-perm-menu [data-value="ask"]')
  await h.act(async () => { askItem.click() })
  await h.flush()
  assert.deepEqual(picked, ['ask'])
  assert.equal(h.doc.querySelector('.omx-perm-menu'), null)
})

test('Wave 2: BotInspector Settings supports inline edits and stages cross-engine switch confirmation', async t => {
  const h = mountDom(t)
  const calls = []
  const bot = {
    id: 'bot-a',
    name: '架构师',
    role: 'Architect',
    sessionId: 's-a',
    model: 'deepseek/deepseek-chat',
    effort: 'high',
    workDir: '/projects/alpha',
    extraDirs: ['/projects/shared'],
    permission: 'ask',
    segments: [],
    tasks: [],
  }
  const snap = {
    phase: 'ready',
    revision: 1,
    bots: [bot],
    mainBotIds: ['bot-a'],
    sections: [],
    rooms: [],
    privateArchives: [],
    waiting: {},
    tasks: [],
    works: [],
    pausedWorks: [],
    recentStoppedWorks: [],
    approvals: [],
    prefs: {},
    readOnly: false,
  }
  const run = async payload => {
    calls.push(payload)
    if (payload.name !== undefined) bot.name = payload.name
    if (payload.role !== undefined) bot.role = payload.role ?? undefined
    if (payload.workDir !== undefined) bot.workDir = payload.workDir ?? undefined
    if (payload.extraDirs !== undefined) bot.extraDirs = payload.extraDirs
    if (payload.model !== undefined) bot.model = payload.model
    if (payload.effort !== undefined) bot.effort = payload.effort ?? undefined
    return { ok: true, bot: { ...bot } }
  }

  const renderInspector = (targetSnap = snap) => h.root.render(h.React.createElement(h.ui.BotInspector, {
    t: h.t,
    useTabInfo: () => ({ tab: { navigation: { params: { sessionId: bot.sessionId } } } }),
    useBots: h.createHook(targetSnap),
    useSessionStatus: h.createHook(new Map()),
    botsClient: { readCatalogs: async () => SAMPLE_CATALOGS },
    readCatalogs: async () => SAMPLE_CATALOGS,
    openSession: () => {},
    run,
  }))

  await h.act(async () => { renderInspector() })
  await h.flush()
  const settingsTab = [...h.container.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('设置'))
  await h.act(async () => { settingsTab.click() })
  await h.flush(30)

  // Inline name edit (Enter commits)
  const nameInput = h.container.querySelector('input[placeholder="输入 Bot 名称"]')
  assert.ok(nameInput)
  await h.act(async () => {
    h.setInputValue(nameInput, '主架构师')
    h.dispatchKey(nameInput, 'Enter')
  })
  await h.flush()
  assert.equal(calls.at(-1)?.name, '主架构师')

  // Inline role edit (blur commits)
  const roleInput = h.container.querySelector('input[placeholder="例如 主编、编导"]')
  assert.ok(roleInput)
  await h.act(async () => {
    h.setInputValue(roleInput, 'Tech Lead')
    roleInput.focus()
    roleInput.blur()
  })
  await h.flush()
  assert.equal(calls.at(-1)?.role, 'Tech Lead')

  // Inline Escape reverts draft and triggers ZERO updateBot calls even with synchronous blur()
  const callsBeforeEsc = calls.length
  await h.act(async () => {
    nameInput.focus()
    h.setInputValue(nameInput, '误改名称')
    h.dispatchKey(nameInput, 'Escape')
    nameInput.blur()
  })
  await h.flush()
  assert.equal(calls.length, callsBeforeEsc)
  assert.equal(nameInput.value, '主架构师')

  await h.act(async () => {
    roleInput.focus()
    h.setInputValue(roleInput, '误改角色')
    h.dispatchKey(roleInput, 'Escape')
    roleInput.blur()
  })
  await h.flush()
  assert.equal(calls.length, callsBeforeEsc)
  assert.equal(roleInput.value, 'Tech Lead')

  const workDirInput = h.container.querySelector('input[placeholder="输入本地目录绝对路径"]')
  assert.ok(workDirInput)
  await h.act(async () => {
    workDirInput.focus()
    h.setInputValue(workDirInput, '/wrong/dir')
    h.dispatchKey(workDirInput, 'Escape')
    workDirInput.blur()
  })
  await h.flush()
  assert.equal(calls.length, callsBeforeEsc)
  assert.equal(workDirInput.value, '/projects/alpha')

  // Clearing role inline sends empty string '' (NOT null) and passes real host Zod parseInput
  await h.act(async () => {
    h.setInputValue(roleInput, '')
    roleInput.focus()
    roleInput.blur()
  })
  await h.flush()
  const clearRoleCall = calls.at(-1)
  assert.equal(clearRoleCall?.role, '')
  assert.equal(parseInput({ ...clearRoleCall, requestId: 'req-clear-role-1' }).role, '')

  // Inline extraDirs add & remove
  const extraInput = h.container.querySelector('input[aria-label="附加可读目录"], .omx-bot-dir-input input[aria-label="附加可读目录"]')
  assert.ok(extraInput)
  await h.act(async () => {
    h.setInputValue(extraInput, '/projects/docs')
    h.dispatchKey(extraInput, 'Enter')
  })
  await h.flush()
  assert.deepEqual(calls.at(-1)?.extraDirs, ['/projects/shared', '/projects/docs'])

  // Staged cross-engine switch confirm (API -> Local CLI)
  const modelTrigger = h.container.querySelector('[aria-label="模型"]')
  assert.ok(modelTrigger)
  const callsBeforeModel = calls.length
  await h.act(async () => { modelTrigger.click() })
  await h.flush()
  const localOption = [...h.doc.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button')]
    .find(el => el.textContent.includes('Claude Code Sonnet'))
  assert.ok(localOption)
  await h.act(async () => { localOption.click() })
  await h.flush()
  assert.equal(calls.length, callsBeforeModel)
  const confirmCard = h.container.querySelector('[data-staged-engine-switch="true"]')
  assert.ok(confirmCard)

  // Cancel discards staged switch
  const cancelBtn = [...confirmCard.querySelectorAll('button')].find(b => b.textContent.trim() === '取消')
  await h.act(async () => { cancelBtn.click() })
  await h.flush()
  assert.equal(h.container.querySelector('[data-staged-engine-switch="true"]'), null)
  assert.equal(calls.length, callsBeforeModel)

  // Stage again and confirm switch -> clears effort
  await h.act(async () => { modelTrigger.click() })
  await h.flush()
  const localOption2 = [...h.doc.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button')]
    .find(el => el.textContent.includes('Claude Code Sonnet'))
  await h.act(async () => { localOption2.click() })
  await h.flush()
  const confirmBtn = [...h.container.querySelectorAll('[data-staged-engine-switch="true"] button')]
    .find(b => b.textContent.trim() === '确认切换')
  assert.ok(confirmBtn)
  await h.act(async () => { confirmBtn.click() })
  await h.flush()
  assert.equal(calls.at(-1)?.model, 'local-claude-code/sonnet')
  assert.equal(calls.at(-1)?.effort, null)
})

test('Wave 2: GroupDrawer auto-save, min-member guard, privacy-filtered delegations timeline, and 2-click armed task cancel', async t => {
  const h = mountDom(t)
  // Unit check delegationsForRoom privacy filtering + higher-priority private deletion + dedup + ordering
  const deduped = h.ui.delegationsForRoom({
    works: [
      { workId: 'w-act', ref: 'W1', roomId: 'room-1', visibility: 'room', privacyScoped: false, fromBotId: 'b1', toBotId: 'b2', status: 'running', updatedAt: 100 },
      { workId: 'w-priv', ref: 'W2', roomId: 'room-1', visibility: 'private', fromBotId: 'b1', toBotId: 'b2', status: 'running', updatedAt: 200 },
      { workId: 'w-scoped', ref: 'W3', roomId: 'room-1', visibility: 'room', privacyScoped: true, fromBotId: 'b1', toBotId: 'b2', status: 'running', updatedAt: 300 },
      { workId: 'w-escalate', ref: 'W5', roomId: 'room-1', fromBotId: 'b1', toBotId: 'b2', status: 'running', updatedAt: 350 },
    ],
    pausedWorks: [
      { id: 'w-act', ref: 'W1', roomId: 'room-1', visibility: 'room', privacyScoped: false, from: 'b1', to: 'b2', reason: 'no_progress', at: 150 },
      { id: 'w-escalate', ref: 'W5', roomId: 'room-1', visibility: 'private', privacyScoped: true, from: 'b1', to: 'b2', reason: 'no_progress', at: 360 },
    ],
    recentStoppedWorks: [
      { workId: 'w-act', ref: 'W1', roomId: 'room-1', status: 'stopped', updatedAt: 50 },
      { workId: 'w-old', ref: 'W4', roomId: 'room-1', visibility: 'room', privacyScoped: false, status: 'stopped', updatedAt: 40 },
    ],
  }, 'room-1')
  assert.deepEqual(deduped.map(d => d.workId), ['w-act', 'w-old'])
  assert.equal(deduped[0].stage, 'paused')

  const patches = []
  const taskCancels = []
  const openedSessions = []
  const room = {
    id: 'room-1',
    name: '发布群',
    members: ['b1', 'b2'],
    admin: 'b1',
    mode: 'everyone',
    permission: 'default',
    workDir: '/projects/room',
    extraDirs: [],
    notice: '初始公告',
    tasks: {
      'gt-1': { id: 'gt-1', botId: 'b2', goal: '整理发布清单', status: 'active' },
    },
    todos: [],
  }
  const bots = [
    { id: 'b1', name: '主编', sessionId: 's1' },
    { id: 'b2', name: '研发', sessionId: 's2' },
    { id: 'b3', name: '测试', sessionId: 's3' },
  ]
  const delegations = [
    { workId: 'w-live', ref: 'W1', roomId: 'room-1', visibility: 'room', privacyScoped: false, fromBotId: 'b1', toBotId: 'b2', status: 'running', title: '执行联调', sessionId: 's-w-live', stage: 'active', updatedAt: 500 },
    { workId: 'w-secret-1', ref: 'WS1', roomId: 'room-1', visibility: 'private', fromBotId: 'b1', toBotId: 'b2', status: 'running', title: 'SECRET_PRIVATE', stage: 'active', updatedAt: 600 },
    { workId: 'w-secret-2', ref: 'WS2', roomId: 'room-1', visibility: 'room', privacyScoped: true, fromBotId: 'b1', toBotId: 'b2', status: 'stopped', title: 'SECRET_SCOPED', stage: 'stopped', updatedAt: 600 },
    ...Array.from({ length: 7 }, (_, i) => ({
      workId: `w-done-${i}`,
      ref: `D${i}`,
      roomId: 'room-1',
      visibility: 'room',
      privacyScoped: false,
      fromBotId: 'b1',
      toBotId: 'b2',
      status: 'stopped',
      title: `历史委派 ${i + 1}`,
      stage: 'stopped',
      endedAt: 400 - i * 10,
    })),
  ]
  const client = {
    updateGroup: async (roomId, patch) => { patches.push({ roomId, patch }); return { ok: true } },
    applyGroupTask: async (roomId, body) => { taskCancels.push({ roomId, body }); return { ok: true } },
  }

  const renderDrawer = (activeTab, targetRoom = room) => h.root.render(h.React.createElement(h.ui.GroupDrawer, {
    open: true,
    activeTab,
    onTabChange: () => {},
    onClose: () => {},
    room: targetRoom,
    bots,
    sections: [{ id: 'sec-1', name: '分组A', order: 0 }],
    delegations,
    readOnly: false,
    botsClient: client,
    readCatalogs: async () => SAMPLE_CATALOGS,
    openSession: id => openedSessions.push(id),
    t: h.t,
  }))

  await h.act(async () => { renderDrawer('settings') })
  await h.flush()
  // No bottom Save button
  const saveBtn = [...h.container.querySelectorAll('.omx-room-drawer button')].find(b => b.textContent.trim() === '保存')
  assert.equal(saveBtn, undefined)

  // Unchecking below 2 members blocks PATCH and shows alert
  const checkboxes = [...h.container.querySelectorAll('.omx-group-member-option input[type="checkbox"]')]
  await h.act(async () => { checkboxes[1].click() })
  await h.flush()
  assert.equal(patches.length, 0)
  assert.match(h.container.textContent, /至少保留 2 位成员/)

  // Picking PermissionPicker auto-saves immediately
  const permBtn = h.container.querySelector('.omx-perm-trigger')
  await h.act(async () => { permBtn.click() })
  await h.flush()
  await h.act(async () => { h.doc.querySelector('.omx-perm-menu [data-value="read-only"]').click() })
  await h.flush()
  assert.deepEqual(patches.at(-1), { roomId: 'room-1', patch: { permission: 'read-only' } })

  // Escape on GroupDrawer inline name, workDir, and notice reverts draft and triggers ZERO PATCH calls
  const patchesBeforeEsc = patches.length
  const gNameInput = h.container.querySelector('.omx-room-drawer input[maxlength="60"]')
  assert.ok(gNameInput)
  await h.act(async () => {
    gNameInput.focus()
    h.setInputValue(gNameInput, '误改群名')
    h.dispatchKey(gNameInput, 'Escape')
    gNameInput.blur()
  })
  await h.flush()
  assert.equal(patches.length, patchesBeforeEsc)
  assert.equal(gNameInput.value, '发布群')

  const gDirInput = h.container.querySelector('.omx-room-drawer input[placeholder="输入本地目录绝对路径"]')
  assert.ok(gDirInput)
  await h.act(async () => {
    gDirInput.focus()
    h.setInputValue(gDirInput, '/wrong/room')
    h.dispatchKey(gDirInput, 'Escape')
    gDirInput.blur()
  })
  await h.flush()
  assert.equal(patches.length, patchesBeforeEsc)
  assert.equal(gDirInput.value, '/projects/room')

  const gNoticeInput = h.container.querySelector('.omx-room-drawer textarea[placeholder="置顶给全员看的规则、目标或背景说明（选填）"]')
  assert.ok(gNoticeInput)
  await h.act(async () => {
    gNoticeInput.focus()
    h.setInputValue(gNoticeInput, '误改公告')
    h.dispatchKey(gNoticeInput, 'Escape')
    gNoticeInput.blur()
  })
  await h.flush()
  assert.equal(patches.length, patchesBeforeEsc)
  assert.equal(gNoticeInput.value, '初始公告')

  // Switch to tasks tab: privacy filter + 5-settled pagination + openSession + 2-click armed cancel
  await h.act(async () => { renderDrawer('tasks') })
  await h.flush()
  assert.equal(h.container.textContent.includes('SECRET_PRIVATE'), false)
  assert.equal(h.container.textContent.includes('SECRET_SCOPED'), false)
  assert.equal(h.container.querySelectorAll('.omx-room-delegation-row').length, 6) // 1 active + 5 settled

  const showAllBtn = [...h.container.querySelectorAll('.omx-room-delegations-card button')]
    .find(b => b.textContent.includes('显示全部 (7)'))
  assert.ok(showAllBtn)
  await h.act(async () => { showAllBtn.click() })
  await h.flush()
  assert.equal(h.container.querySelectorAll('.omx-room-delegation-row').length, 8)
  const showLessBtn = [...h.container.querySelectorAll('.omx-room-delegations-card button')]
    .find(b => b.textContent.trim() === '收起')
  assert.ok(showLessBtn)
  await h.act(async () => { showLessBtn.click() })
  await h.flush()
  assert.equal(h.container.querySelectorAll('.omx-room-delegation-row').length, 6)

  const openSessBtn = [...h.container.querySelectorAll('.omx-room-delegations-card button')]
    .find(b => b.textContent.includes('打开会话'))
  assert.ok(openSessBtn)
  await h.act(async () => { openSessBtn.click() })
  assert.deepEqual(openedSessions, ['s-w-live'])

  // 2-click armed task cancel
  const cancelBtn = [...h.container.querySelectorAll('.omx-task-card button')].find(b => b.textContent.trim() === '取消任务')
  assert.ok(cancelBtn)
  await h.act(async () => { cancelBtn.click() })
  await h.flush()
  assert.equal(taskCancels.length, 0)
  const confirmCancelBtn = [...h.container.querySelectorAll('.omx-task-card button')].find(b => b.textContent.trim() === '确认取消')
  assert.ok(confirmCancelBtn)
  // Switching away from tasks tab disarms cancel
  await h.act(async () => { renderDrawer('todos') })
  await h.flush()
  await h.act(async () => { renderDrawer('tasks') })
  await h.flush()
  assert.equal([...h.container.querySelectorAll('.omx-task-card button')].find(b => b.textContent.trim() === '确认取消'), undefined)
  // Re-arm and confirm room switch disarms cancel
  await h.act(async () => { [...h.container.querySelectorAll('.omx-task-card button')].find(b => b.textContent.trim() === '取消任务').click() })
  await h.flush()
  await h.act(async () => { renderDrawer('tasks', { ...room, id: 'room-2' }) })
  await h.flush()
  assert.equal([...h.container.querySelectorAll('.omx-task-card button')].find(b => b.textContent.trim() === '确认取消'), undefined)
  // Switch back, arm, confirm
  await h.act(async () => { renderDrawer('tasks', room) })
  await h.flush()
  await h.act(async () => { [...h.container.querySelectorAll('.omx-task-card button')].find(b => b.textContent.trim() === '取消任务').click() })
  await h.flush()
  await h.act(async () => { [...h.container.querySelectorAll('.omx-task-card button')].find(b => b.textContent.trim() === '确认取消').click() })
  await h.flush()
  assert.deepEqual(taskCancels, [{ roomId: 'room-1', body: { action: 'cancel', id: 'gt-1', bot: 'b2' } }])

  // Failed auto-save rolls back local draft to persisted room snapshot
  client.updateGroup = async () => { throw Object.assign(new Error('denied'), { code: 'forbidden' }) }
  await h.act(async () => { renderDrawer('settings', room) })
  await h.flush()
  const rollbackName = h.container.querySelector('.omx-room-drawer input[maxlength="60"]')
  await h.act(async () => {
    h.setInputValue(rollbackName, '失败群名')
    h.dispatchKey(rollbackName, 'Enter')
  })
  await h.flush(30)
  assert.equal(rollbackName.value, '发布群')
  assert.ok(h.container.querySelector('[role="alert"]'))
})

test('Wave 2: LocalAgentsPanel collapses add forms by default, honors IME Escape and Cancel, and resets on readOnly', async t => {
  const h = mountDom(t)
  const cachedSnap = { readOnly: false, localAgents: { builtIn: [], custom: [], profiles: [] } }
  const client = {
    subscribe: () => () => {},
    getSnapshot: () => cachedSnap,
    readLocalAgents: async () => cachedSnap.localAgents,
  }
  const renderPanel = (readOnly = false) => h.root.render(h.React.createElement(h.ui.LocalAgentsPanel, {
    botsClient: client,
    readOnly,
    t: h.t,
  }))

  await h.act(async () => { renderPanel(false) })
  await h.flush()
  assert.equal(h.container.querySelector('input[aria-label="Profile 名称"]'), null)
  assert.equal(h.container.querySelector('input[aria-label="显示名称"]'), null)

  const openProfBtn = [...h.container.querySelectorAll('button')].find(b => b.textContent.includes('新建 Profile'))
  assert.ok(openProfBtn)
  await h.act(async () => { openProfBtn.click() })
  await h.flush()
  const profInput = h.container.querySelector('input[aria-label="Profile 名称"]')
  assert.ok(profInput)

  // IME Escape keeps form open
  await h.act(async () => { h.dispatchKey(profInput, 'Escape', { isComposing: true, keyCode: 229 }) })
  await h.flush()
  assert.ok(h.container.querySelector('input[aria-label="Profile 名称"]'))

  // Normal Escape collapses form and restores focus to trigger
  await h.act(async () => { h.dispatchKey(profInput, 'Escape') })
  await h.flush(30)
  assert.equal(h.container.querySelector('input[aria-label="Profile 名称"]'), null)
  assert.equal(h.doc.activeElement?.textContent?.includes('新建 Profile'), true)

  // Reopen and click Cancel button -> collapses and restores focus
  await h.act(async () => {
    [...h.container.querySelectorAll('button')].find(b => b.textContent.includes('新建 Profile')).click()
  })
  await h.flush()
  const cancelProfBtn = [...h.container.querySelectorAll('form button')].find(b => b.textContent.trim() === '取消')
  assert.ok(cancelProfBtn)
  await h.act(async () => { cancelProfBtn.click() })
  await h.flush(30)
  assert.equal(h.container.querySelector('input[aria-label="Profile 名称"]'), null)
  assert.equal(h.doc.activeElement?.textContent?.includes('新建 Profile'), true)

  // Open both forms then switch to readOnly -> both collapse
  await h.act(async () => {
    [...h.container.querySelectorAll('button')].find(b => b.textContent.includes('新建 Profile')).click()
    ;[...h.container.querySelectorAll('button')].find(b => b.textContent.includes('添加自定义 CLI')).click()
  })
  await h.flush()
  assert.ok(h.container.querySelector('input[aria-label="Profile 名称"]'))
  assert.ok(h.container.querySelector('input[aria-label="显示名称"]'))

  await h.act(async () => { renderPanel(true) })
  await h.flush()
  assert.equal(h.container.querySelector('input[aria-label="Profile 名称"]'), null)
  assert.equal(h.container.querySelector('input[aria-label="显示名称"]'), null)
})

test('Wave 2: styles.css and locales.js invariants (no bare colors, no transition: all, no middot, paired keys)', () => {
  const styles = readFileSync(join(here, 'styles.css'), 'utf8')
  const tail = styles.slice(styles.indexOf('.omx-perm-trigger'))
  assert.ok(tail.length > 200)
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(tail), false)
  assert.equal(/rgba?\(/i.test(tail), false)
  assert.equal(/transition\s*:\s*all\b/i.test(tail), false)
  assert.match(tail, /\.omx-perm-menu/)
  assert.match(tail, /\.omx-perm-menu\s*\{[^}]*background:\s*var\(--dsw-alias-bg-layer-2,\s*var\(--dsw-alias-bg-base\)\)/s)
  assert.match(tail, /\.omx-engine-confirm-card/)
  assert.match(tail, /\.omx-room-delegations-card/)

  const requiredKeys = [
    'permDescDefault', 'permDescReadOnly', 'permDescAsk', 'permDescWorkspace',
    'permDescReview', 'permDescFullAccess', 'permDangerSection',
    'engineSwitchConfirmTitle', 'engineSwitchToLocalDesc', 'engineSwitchToApiDesc',
    'engineSwitchConfirmAction', 'groupDelegationsTitle', 'groupDelegationsShowAll',
    'groupDelegationsShowLess', 'groupMembersMinError', 'taskCancelConfirm',
    'localProfileOpenForm', 'localCustomOpenForm',
  ]
  for (const key of requiredKeys) {
    assert.ok(key in zh, `locale key ${key} must exist in zh`)
    assert.ok(key in en, `locale key ${key} must exist in en`)
  }
  assert.equal([...Object.values(zh), ...Object.values(en)].some((v) => String(v).includes('\u00b7')), false)
})
