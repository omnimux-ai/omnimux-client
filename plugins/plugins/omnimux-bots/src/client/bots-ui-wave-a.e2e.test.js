// SPDX-License-Identifier: AGPL-3.0-only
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
import { zh, en } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../..')
const require = createRequire(import.meta.url)

async function compileWaveABundle() {
  const katexCssStub = {
    name: 'katex-css-stub-wave-a',
    setup(build) {
      build.onResolve({ filter: /katex.*\.css$/ }, args => ({ path: args.path, namespace: 'katex-stub' }))
      build.onLoad({ filter: /.*/, namespace: 'katex-stub' }, () => ({ contents: '', loader: 'js' }))
    },
  }
  const result = await esbuild.build({
    absWorkingDir: here,
    stdin: {
      contents: `
        export { GroupChatView, RoomTranscriptViews } from './GroupChatView.jsx'
        export { GroupReplyPicker } from './GroupReplyPicker.jsx'
        export { PermissionPicker } from './PermissionPicker.jsx'
        export { TaskHeaderBar, TaskActionDock, formatRelativeAge } from './TaskHeaderBar.jsx'
        export { TaskReportModal, SectionFormModal, DeleteBotConfirmModal, DeleteGroupConfirmModal } from './commands.jsx'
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

const BUNDLE_CODE = await compileWaveABundle()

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
  dom.window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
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
  setGlobal('Element', dom.window.Element)
  setGlobal('window', dom.window)
  setGlobal('document', dom.window.document)
  setGlobal('HTMLElement', dom.window.HTMLElement)
  setGlobal('HTMLInputElement', dom.window.HTMLInputElement)
  setGlobal('HTMLTextAreaElement', dom.window.HTMLTextAreaElement)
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
  runInThisContext(`(function (require, module, exports) { ${BUNDLE_CODE}\n})`)(require, module, module.exports)
  const container = dom.window.document.getElementById('root')
  const root = createRoot(container)
  const flush = (ms = 10) => React.act(async () => { await new Promise(r => setTimeout(r, ms)) })
  const setInput = (el, val) => {
    const prev = el.value
    el.value = val
    if (el._valueTracker) el._valueTracker.setValue(prev === val ? `${val}__reset` : prev)
    el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  }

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

  return { dom, React, root, container, mod: module.exports, t: makeTranslator(module.exports.zh), act: React.act, flush, setInput }
}

test('Wave A: styles.css fixes tonal error, z-index, L2 popover radii, 12px floor, warn contrast, single hairline, and reduced-motion', () => {
  const css = readFileSync(join(here, 'styles.css'), 'utf8')

  assert.match(css, /\.omx-task-error\s*\{[^}]*background:\s*var\(--dsw-alias-interactive-bg-hover-danger\)/s)
  assert.match(css, /\.omx-task-error\s*\{[^}]*color:\s*var\(--dsw-alias-state-error-primary\)/s)
  assert.equal(/\.omx-task-error\s*\{[^}]*state-error-secondary/s.test(css), false)

  const moveZ = Number(css.match(/\.omx-mem-move-menu\s*\{[^}]*z-index:\s*(\d+)/s)?.[1] ?? 0)
  const permZ = Number(css.match(/\.omx-perm-menu\s*\{[^}]*z-index:\s*(\d+)/s)?.[1] ?? 0)
  assert.ok(moveZ > 1000, `.omx-mem-move-menu z-index ${moveZ} must exceed Drawer (1000)`)
  assert.ok(permZ > 1000, `.omx-perm-menu z-index ${permZ} must exceed Drawer (1000)`)

  for (const sel of ['.omx-task-popover', '.omx-attention-popover', '.omx-worker-dock-popover', '.omx-waiting-popover']) {
    const re = new RegExp(`${sel.replace('.', '\\.')}\\s*\\{[^}]*border-radius:\\s*var\\(--dsw-radius-lg,\\s*16px\\)`, 's')
    assert.match(css, re, `${sel} must use 16px L2 popover radius`)
  }

  for (const sel of [
    '.omx-perm-menu', '.omx-perm-item', '.omx-engine-confirm-card',
    '.omx-room-delegations-card', '.omx-room-delegation-row',
    '.omx-panel-section-trigger', '.omx-panel-row', '.omx-inset-group-card',
    '.omx-room-members-popover', '.omx-room-live-speaker',
    '.omx-reply-picker-trigger', '.omx-reply-picker-popover',
  ]) {
    const block = css.match(new RegExp(`${sel.replace('.', '\\.')}\\s*\\{([^}]*)\\}`, 's'))?.[1] ?? ''
    assert.equal(/corner-shape:\s*round/.test(block), false, `${sel} must not use corner-shape: round`)
  }

  assert.equal(/font-size:\s*1[01]px/.test(css), false, 'styles.css must keep >= 12px font size floor')
  assert.match(css, /\.omx-bot-row-sub\[data-urgent='true'\]\s*\{[^}]*--dsw-alias-state-warn-label/s)
  assert.match(css, /\.omx-bot-inspector-status\[data-state='waiting'\]\s*\{[^}]*--dsw-alias-state-warn-label/s)
  assert.match(css, /\.omx-bot-inspector-sticky\s+\.omx-bot-tabs-wrap[\s\S]*?border-bottom:\s*none;/)
  assert.match(css, /\.omx-panel-sticky-head[\s\S]*?transition:\s*none;/)
  assert.match(css, /\.omx-report-pre\s*\{[^}]*font-family:[^}]*SF Mono/s)
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(/i.test(css), false)
  assert.equal(/backdrop-filter/i.test(css), false)
  assert.equal(/transition\s*:\s*all\b/i.test(css), false)
  assert.equal(/background:\s*var\(--dsw-alias-bg-layer-1\)/.test(css), false)

  assert.equal([...Object.values(zh), ...Object.values(en)].some((v) => String(v).includes('\u00b7')), false)
  for (const key of ['replyPickerAdminDefaultHint', 'dismiss']) {
    assert.ok(key in zh, `locale key ${key} must exist in zh`)
    assert.ok(key in en, `locale key ${key} must exist in en`)
  }
})

test('Wave A: TaskActionDock shows startedAt age, sends follow-up on Enter, releases stopped task from hold, and handles reject Escape', async t => {
  const h = mountDom(t)
  const now = Date.now()
  const sent = []
  const stopped = []
  let currentSnap = {
    readOnly: false,
    bots: [{
      id: 'b1',
      name: '主编',
      sessionId: 's1',
      segments: [],
      tasks: [
        { id: 't1', title: '超长任务标题验证溢出省略效果是否正常', status: 'running', sessionId: 'st1', segments: [], origin: 'task', startedAt: now - 185_000 },
      ],
    }],
    tasks: [
      { id: 't1', botId: 'b1', title: '超长任务标题验证溢出省略效果是否正常', status: 'running', sessionId: 'st1', segments: [], origin: 'task', startedAt: now - 185_000 },
    ],
    works: [],
    recentStoppedWorks: [],
    pausedWorks: [],
    approvals: [{ id: 'a1', botId: 'b1', sessionId: 's1', toolName: 'bash', reason: '需要审批', answerable: true }],
    rooms: [],
    sections: [],
  }
  const client = {
    subscribe: () => () => {},
    getSnapshot: () => currentSnap,
    sendTask: async (id, payload) => { sent.push({ id, payload }); return { ok: true } },
    stopTask: async id => {
      stopped.push(id)
      currentSnap = { ...currentSnap, bots: [{ ...currentSnap.bots[0], tasks: [] }], tasks: [] }
      return { ok: true }
    },
    resolveApproval: async () => ({ ok: true }),
  }
  const renderDock = () => h.root.render(h.React.createElement(h.mod.TaskActionDock, {
    t: h.t,
    sessionId: 's1',
    useBots: sel => sel(currentSnap),
    botsClient: client,
    openSession: () => {},
  }))

  await h.act(async () => { renderDock() })
  await h.flush()

  // Reject editor Escape closes editor and restores focus to Reject button
  const rejectBtn = [...h.container.querySelectorAll('button')].find(b => b.textContent.trim() === '驳回')
  assert.ok(rejectBtn)
  await h.act(async () => { rejectBtn.click() })
  const reasonInput = h.container.querySelector('input[placeholder="补充驳回原因（选填）"]')
  assert.ok(reasonInput)
  await h.act(async () => {
    reasonInput.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  await h.flush()
  assert.equal(h.container.querySelector('.omx-reject-editor'), null)
  assert.equal(h.dom.window.document.activeElement, rejectBtn)

  // Escape inside reject editor while Worker Dock is open cancels rejection without closing Worker Dock
  await h.act(async () => { h.container.querySelector('.omx-worker-dock-pill').click() })
  await h.flush()
  const rejectBtn2 = [...h.container.querySelectorAll('button')].find(b => b.textContent.trim() === '驳回')
  await h.act(async () => { rejectBtn2.click() })
  const chip = h.container.querySelector('.omx-reject-chip')
  assert.ok(chip)
  await h.act(async () => {
    chip.focus()
    chip.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  await h.flush()
  assert.equal(h.container.querySelector('.omx-reject-editor'), null)
  assert.ok(h.dom.window.document.body.querySelector('.omx-worker-dock-popover'), 'Escape in reject editor must not close Worker Dock')

  // Open Worker Dock popover -> startedAt renders 3m
  const pop = h.dom.window.document.body.querySelector('.omx-worker-dock-popover')
  assert.ok(pop)
  assert.match(pop.querySelector('.omx-worker-age')?.textContent ?? '', /3m/)
  assert.ok(pop.querySelector('.omx-task-name-text'))

  // Expand collapsed follow-up row, then Enter sends follow-up
  const steerBtn = [...pop.querySelectorAll('button')].find(b => b.textContent.trim() === '插话')
  assert.ok(steerBtn)
  await h.act(async () => { steerBtn.click() })
  await h.flush()
  const followUpInput = pop.querySelector('input[placeholder="输入追问或纠偏指令"]')
  assert.ok(followUpInput)
  await h.act(async () => { h.setInput(followUpInput, '先跑单测') })
  await h.flush()
  await h.act(async () => {
    followUpInput.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await h.flush()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].id, 't1')
  assert.equal(sent[0].payload.text, '先跑单测')

  // Clicking Stop while hovered releases task from gesture-hold immediately
  await h.act(async () => { pop.dispatchEvent(new h.dom.window.MouseEvent('mouseover', { bubbles: true })) })
  const stopBtn = [...pop.querySelectorAll('button')].find(b => b.textContent.trim() === '停止任务')
  assert.ok(stopBtn)
  await h.act(async () => { stopBtn.click() })
  await h.flush()
  await h.act(async () => { renderDock() })
  await h.flush()
  assert.deepEqual(stopped, ['t1'])
  assert.equal(h.dom.window.document.body.querySelector('.omx-worker-dock-popover'), null)
})

test('Wave A: TaskHeaderBar Stop Task and Cancel Work run cleanly without undefined hold refs', async t => {
  const h = mountDom(t)
  const called = []
  const snap = {
    readOnly: false,
    bots: [{
      id: 'b1',
      name: '主编',
      sessionId: 's1',
      segments: [],
      tasks: [{ id: 't1', title: '任务一', status: 'running', sessionId: 'st1', segments: [], origin: 'task', startedAt: Date.now() - 5000 }],
    }],
    tasks: [{ id: 't1', botId: 'b1', title: '任务一', status: 'running', sessionId: 'st1', segments: [], origin: 'task', startedAt: Date.now() - 5000 }],
    works: [{ workId: 'w1', ref: 'W1', fromBotId: 'b1', toBotId: 'b2', status: 'running', sessionId: 'sw1', startedAt: Date.now() - 5000 }],
    recentStoppedWorks: [],
    pausedWorks: [],
    approvals: [],
    rooms: [],
    sections: [],
  }
  const client = {
    subscribe: () => () => {},
    getSnapshot: () => snap,
    stopTask: async id => { called.push(`stop:${id}`); return { ok: true } },
    cancelWork: async id => { called.push(`cancel:${id}`); return { ok: true } },
  }
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.TaskHeaderBar, {
      t: h.t,
      sessionId: 's1',
      useBots: sel => sel(snap),
      useSessionStatus: sel => sel(new Map()),
      botsClient: client,
      openSession: () => {},
    }))
  })
  await h.flush()
  await h.act(async () => { h.container.querySelector('.omx-task-pill').click() })
  await h.flush()
  const pop = h.dom.window.document.body.querySelector('.omx-task-popover')
  assert.ok(pop)
  const cancelBtn = [...pop.querySelectorAll('button')].find(b => b.textContent.trim() === '取消工单')
  const stopBtn = [...pop.querySelectorAll('button')].find(b => b.textContent.trim() === '停止任务')
  assert.ok(cancelBtn)
  assert.ok(stopBtn)
  await h.act(async () => { cancelBtn.click() })
  await h.flush()
  await h.act(async () => { stopBtn.click() })
  await h.flush()
  assert.deepEqual(called, ['cancel:w1', 'stop:t1'])
  assert.equal(h.container.querySelector('.omx-task-error'), null)
})

test('Wave A: GroupReplyPicker splits admin default vs everyone broadcast in admin reply mode', async t => {
  const h = mountDom(t)
  const picked = []
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.GroupReplyPicker, {
      value: '',
      members: [
        { id: 'b1', name: '主编' },
        { id: 'b2', name: '研发' },
      ],
      replyMode: 'admin',
      adminId: 'b1',
      onSelectTarget: target => picked.push(target),
      t: h.t,
    }))
  })
  await h.flush()
  await h.act(async () => { h.container.querySelector('.omx-reply-picker-trigger').click() })
  await h.flush()
  const opts = [...h.dom.window.document.body.querySelectorAll('.omx-reply-picker-option')]
  assert.equal(opts.length, 4)
  assert.equal(opts[0].getAttribute('aria-selected'), 'true')
  assert.match(opts[0].textContent, /@主编/)
  assert.match(opts[0].textContent, /默认仅管理员回复/)
  assert.equal(opts[1].getAttribute('aria-selected'), 'false')
  assert.match(opts[1].textContent, /全部成员/)
  await h.act(async () => { opts[1].click() })
  assert.deepEqual(picked, ['所有人'])
})

test('Wave A: PermissionPicker sets staticScale, aria-controls, and aria-current', async t => {
  const h = mountDom(t)
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.PermissionPicker, {
      value: 'ask',
      onChange: () => {},
      options: [
        { value: 'read-only', label: '只读' },
        { value: 'ask', label: '需要询问' },
      ],
      t: h.t,
    }))
  })
  await h.flush()
  const trigger = h.container.querySelector('.omx-perm-trigger')
  assert.ok(trigger)
  assert.equal(trigger.getAttribute('aria-controls'), null)
  await h.act(async () => { trigger.click() })
  await h.flush()
  const menu = h.dom.window.document.body.querySelector('.omx-perm-menu')
  assert.ok(menu?.id)
  assert.equal(trigger.getAttribute('aria-controls'), menu.id)
  const selectedItem = menu.querySelector('[data-value="ask"]')
  assert.equal(selectedItem.getAttribute('aria-current'), 'true')
  assert.equal(selectedItem.getAttribute('role'), 'menuitem')
})

test('Wave A: GroupChatView opens at scroll bottom on initial room load and hides duplicate header stop in native scroll mode', async t => {
  const h = mountDom(t)
  const rows = Array.from({ length: 12 }, (_, idx) => ({
    seq: idx + 1,
    from: idx % 2 === 0 ? 'user' : 'b1',
    text: `消息 ${idx + 1}`,
    ts: 1_700_000_000_000 + idx * 1000,
  }))
  let resolveRows
  const room = { id: 'r1', name: '测试群', members: ['b1'], mode: 'everyone' }
  const snapshot = {
    readOnly: false,
    activeRoomId: 'r1',
    bots: [{ id: 'b1', name: '研发', color: 'blue', sessionId: 'sb1' }],
    rooms: [room],
    sections: [],
    approvals: [],
    pausedWorks: [],
    works: [],
    roomSpeakers: { r1: [{ botId: 'b1', status: 'running' }] },
    prefs: {},
  }
  const stableComp = { draft: '', sending: false, failures: [], activeRequestId: null }
  const client = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    subscribeRoomComposer: () => () => {},
    getRoomComposer: () => stableComp,
    readRoomRows: () => new Promise(resolve => { resolveRows = resolve }),
    setRoomDraft: () => {},
    stopGroup: async () => ({ ok: true }),
    readCatalogs: async () => ({ models: [], agentPresets: [], permissions: { options: [] } }),
  }
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.GroupChatView, {
      t: h.t,
      useBots: sel => sel(snapshot),
      botsClient: client,
      readCatalogs: client.readCatalogs,
      openSession: () => {},
    }))
  })
  await h.flush()
  const scrollEl = h.container.querySelector('.omx-room-scroll')
  assert.ok(scrollEl)
  Object.defineProperty(scrollEl, 'scrollHeight', { value: 2000, configurable: true })
  Object.defineProperty(scrollEl, 'clientHeight', { value: 400, configurable: true })
  scrollEl.scrollTop = 0
  await h.act(async () => { resolveRows({ rows, hasMore: false }) })
  await h.flush()
  assert.equal(scrollEl.scrollTop, 2000, 'initial room load must auto-scroll to latest message even when starting at scrollTop 0')

  // Switching from populated r1 -> async-loaded r2 must also scroll r2 to bottom (no stale-rows latch)
  let resolveR2Rows
  const twoRoomSnap = {
    ...snapshot,
    activeRoomId: 'r2',
    rooms: [
      room,
      { id: 'r2', name: '第二群', members: ['b1'], mode: 'everyone' },
    ],
  }
  const r2Client = {
    ...client,
    getSnapshot: () => twoRoomSnap,
    readRoomRows: () => new Promise(resolve => { resolveR2Rows = resolve }),
  }
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.GroupChatView, {
      t: h.t,
      useBots: sel => sel(twoRoomSnap),
      botsClient: r2Client,
      readCatalogs: r2Client.readCatalogs,
      openSession: () => {},
    }))
  })
  await h.flush()
  scrollEl.scrollTop = 0
  await h.act(async () => {
    resolveR2Rows({ rows: rows.map(r => ({ ...r, text: `二群消息 ${r.seq}` })), hasMore: false })
  })
  await h.flush()
  assert.equal(scrollEl.scrollTop, 2000, 'switching rooms must auto-scroll newly loaded room to latest message')

  // Native host scroll mode suppresses duplicate header Stop all button
  const nativeSnap = {
    ...snapshot,
    rooms: [{
      id: 'r1',
      name: '原生群',
      members: ['b1'],
      mode: 'everyone',
      sessionId: 'relay-r1',
      log: [{ seq: 1, from: 'b1', fromName: '研发', text: '测试消息', ts: Date.now() }],
    }],
  }
  const fakeSession = {
    getSnapshot: () => ({ openState: 'open' }),
    subscribe: () => () => {},
  }
  const fakeRef = {
    sessionId: 'relay-r1',
    ready: Promise.resolve({ session: fakeSession }),
    release: () => {},
  }
  const fakeSessions = {
    retain: () => fakeRef,
    list: { getSnapshot: () => ({ byId: { 'relay-r1': {} } }), subscribe: () => () => {} },
    refresh: async () => {},
  }
  const nativeClient = {
    ...client,
    getSnapshot: () => nativeSnap,
    readRoomRows: async () => ({ rows, hasMore: false }),
  }
  const FakeSessionProvider = ({ children }) => children
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.GroupChatView, {
      t: h.t,
      useBots: sel => sel(nativeSnap),
      botsClient: nativeClient,
      readCatalogs: nativeClient.readCatalogs,
      openSession: () => {},
      SessionProvider: FakeSessionProvider,
      sessions: fakeSessions,
      renderSlot: () => h.React.createElement('div', { 'data-conversation-scroll': 'true' }, h.React.createElement(h.mod.RoomTranscriptViews)),
    }))
  })
  await h.flush()
  const headerStop = [...h.container.querySelectorAll('.omx-room-header-actions button')].find(b => b.textContent.trim() === '全部停止')
  assert.equal(headerStop, undefined, 'native scroll mode must suppress duplicate header Stop all button')
})

test('Wave A: ModalInlineError persists inside modals and TaskReportModal keeps content on status change with Copy and Retry', async t => {
  const h = mountDom(t)
  let calls = 0
  let shouldFail = true
  const readTaskReport = async () => {
    calls += 1
    if (shouldFail) {
      const err = new Error('boom')
      err.code = 'unavailable'
      throw err
    }
    return { content: 'REPORT_BODY_OK', totalLength: 14, hasMore: false, status: 'running' }
  }
  const renderReport = status => h.root.render(h.React.createElement(h.mod.TaskReportModal, {
    open: true,
    task: { id: 'tk1', title: '报告测试', status },
    botId: 'b1',
    readTaskReport,
    t: h.t,
    onClose: () => {},
  }))

  await h.act(async () => { renderReport('running') })
  await h.flush()
  assert.equal(calls, 1)
  const retryBtn = [...h.dom.window.document.body.querySelectorAll('button')].find(b => b.textContent.trim() === '重试')
  assert.ok(retryBtn, 'TaskReportModal must show Retry button on error')

  shouldFail = false
  await h.act(async () => { retryBtn.click() })
  await h.flush()
  assert.equal(calls, 2)
  assert.equal(h.dom.window.document.body.querySelector('.omx-report-pre')?.textContent, 'REPORT_BODY_OK')
  assert.ok([...h.dom.window.document.body.querySelectorAll('button')].find(b => b.textContent.trim() === '复制'))

  // Status transition from running -> done must NOT wipe loaded content or trigger refetch
  await h.act(async () => { renderReport('done') })
  await h.flush()
  assert.equal(calls, 2, 'status change must not reload report')
  assert.equal(h.dom.window.document.body.querySelector('.omx-report-pre')?.textContent, 'REPORT_BODY_OK')

  // SectionFormModal renders persistent inline error alert instead of transient toast
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.SectionFormModal, {
      open: true,
      mode: 'create',
      run: async () => { throw Object.assign(new Error('conflict'), { code: 'conflict' }) },
      t: h.t,
      onClose: () => {},
      onSaved: () => {},
    }))
  })
  await h.flush()
  const nameInput = h.dom.window.document.body.querySelector('input[placeholder="例如 内容团队"]')
  assert.ok(nameInput)
  await h.act(async () => { h.setInput(nameInput, '重复组') })
  await h.act(async () => {
    h.dom.window.document.body.querySelector('form.omx-bot-form').dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }))
  })
  await h.flush()
  const inlineErr = h.dom.window.document.body.querySelector('.omx-modal-inline-error[role="alert"]')
  assert.ok(inlineErr, 'SectionFormModal must display persistent inline error alert')

  // DeleteBotConfirmModal and DeleteGroupConfirmModal must show message AND persistent inline error on failure
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.DeleteBotConfirmModal, {
      open: true,
      bot: { id: 'b1', name: '测试 Bot', private: false },
      run: async () => { throw Object.assign(new Error('forbidden'), { code: 'forbidden' }) },
      t: h.t,
      onClose: () => {},
      onDeleted: () => {},
    }))
  })
  await h.flush()
  assert.ok(h.dom.window.document.body.querySelector('.omx-confirm-message'))
  const delBotBtn = [...h.dom.window.document.body.querySelectorAll('button')].find(b => b.textContent.trim() === '删除 Bot')
  assert.ok(delBotBtn)
  await h.act(async () => { delBotBtn.click() })
  await h.flush()
  assert.ok(h.dom.window.document.body.querySelector('.omx-modal-inline-error[role="alert"]'), 'DeleteBotConfirmModal must render inline error')

  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.DeleteGroupConfirmModal, {
      open: true,
      room: { id: 'r1', name: '测试群' },
      deleteGroup: async () => { throw Object.assign(new Error('unavailable'), { code: 'unavailable' }) },
      t: h.t,
      onClose: () => {},
      onDeleted: () => {},
    }))
  })
  await h.flush()
  assert.ok(h.dom.window.document.body.querySelector('.omx-confirm-message'))
  const delGrpBtn = [...h.dom.window.document.body.querySelectorAll('button')].find(b => b.textContent.trim() === '删除群聊')
  assert.ok(delGrpBtn)
  await h.act(async () => { delGrpBtn.click() })
  await h.flush()
  assert.ok(h.dom.window.document.body.querySelector('.omx-modal-inline-error[role="alert"]'), 'DeleteGroupConfirmModal must render inline error')
})
