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

async function compileChatBundle() {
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
        export { GroupChatView, GroupApprovalDock, RoomComposerApprovalDock, RoomTranscriptViews } from './GroupChatView.jsx'
        export { GroupReplyPicker, GroupComposerReplyPicker, resolveGroupDraftAudience, applyLeadingReplyTarget } from './GroupReplyPicker.jsx'
        export { registerRoomReplyHandler, triggerRoomReply } from './RoomMentionTrigger.jsx'
        export { TaskHeaderBar, TaskActionDock, formatRelativeAge } from './TaskHeaderBar.jsx'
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

const BUNDLE_CODE = await compileChatBundle()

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

  return { dom, React, root, container, mod: module.exports, t: makeTranslator(module.exports.zh), act: React.act, flush }
}

test('PR 2: resolveGroupDraftAudience and applyLeadingReplyTarget handle leading mentions accurately', async t => {
  const h = mountDom(t)
  const members = [
    { id: 'b1', name: '主编' },
    { id: 'b2', name: 'QA Bot' },
    { id: 'b3', name: '研发' },
  ]
  assert.equal(h.mod.resolveGroupDraftAudience('同步进度', members, 'everyone', '所有人').kind, 'all')
  assert.equal(h.mod.resolveGroupDraftAudience('同步进度', members, 'admin', '所有人').kind, 'admin-default')
  assert.equal(h.mod.resolveGroupDraftAudience('@everyone 同步进度', members, 'admin', '所有人').kind, 'all')
  const multi = h.mod.resolveGroupDraftAudience('@主编 @QA Bot 请确认', members, 'everyone', '所有人')
  assert.equal(multi.kind, 'members')
  assert.deepEqual(multi.targets.map(m => m.id), ['b1', 'b2'])
  assert.equal(h.mod.resolveGroupDraftAudience('@主编) 请确认', members, 'everyone', '所有人').kind, 'members')
  assert.equal(h.mod.resolveGroupDraftAudience('@主编、请确认', members, 'everyone', '所有人').kind, 'members')
  assert.equal(h.mod.applyLeadingReplyTarget('@主编 请确认', '研发', members, '所有人'), '@研发 请确认')
  assert.equal(h.mod.applyLeadingReplyTarget('@主编 请确认', '', members, '所有人'), '请确认')
  assert.equal(h.mod.applyLeadingReplyTarget('', '主编', members, '所有人'), '@主编 ')
})

test('PR 2: GroupComposerReplyPicker registers per-session reply bridge using inputActions.setDraft', async t => {
  const h = mountDom(t)
  const drafts = []
  const snapshot = {
    readOnly: false,
    bots: [
      { id: 'b1', name: '主编', role: '统筹', sessionId: 's-b1' },
      { id: 'b2', name: '研发', role: '实现', sessionId: 's-b2' },
    ],
    rooms: [
      { id: 'r1', name: '发布群', members: ['b1', 'b2'], admin: 'b1', mode: 'everyone', sessionId: 'bot-room-relay-r1' },
    ],
  }
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.GroupComposerReplyPicker, {
      t: h.t,
      sessionId: 'bot-room-relay-r1',
      useInput: sel => sel({ draft: '@主编 看一下' }),
      inputActions: { setDraft: next => drafts.push(next) },
      useBots: sel => sel(snapshot),
    }))
  })
  await h.flush()
  assert.match(h.container.textContent, /回复：@主编/)
  assert.equal(h.mod.triggerRoomReply('bot-room-relay-r1', '研发'), true)
  assert.deepEqual(drafts, ['@研发 看一下'])
  assert.equal(h.mod.triggerRoomReply('other-session', '研发'), false)

  // insertText fallback requires captureInsertion() span with draftRev
  const inserted = []
  const spanObj = { start: 0, end: 0, draftRev: 7 }
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.GroupComposerReplyPicker, {
      t: h.t,
      sessionId: 'bot-room-relay-r1',
      useInput: sel => sel({ draft: '' }),
      inputActions: {
        captureInsertion: () => spanObj,
        insertText: (text, span) => { inserted.push({ text, span }); return Boolean(span && span.draftRev === 7) },
      },
      useBots: sel => sel(snapshot),
    }))
  })
  await h.flush()
  assert.equal(h.mod.triggerRoomReply('bot-room-relay-r1', '研发'), true)
  assert.deepEqual(inserted, [{ text: '@研发 ', span: spanObj }])

  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.GroupComposerReplyPicker, {
      t: h.t,
      sessionId: 'bot-room-relay-r1',
      useInput: sel => sel({ draft: '' }),
      inputActions: {
        captureInsertion: () => null,
        insertText: () => { throw new Error('must not be called without span') },
      },
      useBots: sel => sel(snapshot),
    }))
  })
  await h.flush()
  assert.equal(h.mod.triggerRoomReply('bot-room-relay-r1', '研发'), false)
})

test('PR 2: GroupChatView single-row avatar cluster popover, grouping, reply, live stop, jump-latest, and 1/2 approval dock', async t => {
  const h = mountDom(t)
  const baseTs = Date.now() - 10 * 60_000
  const stoppedCalls = []
  const draftUpdates = []
  const snapshot = {
    readOnly: false,
    activeRoomId: 'r1',
    bots: [
      { id: 'b1', name: '主编', color: 'blue', sessionId: 's1' },
      { id: 'b2', name: '研发', color: 'green', sessionId: 's2' },
      { id: 'b3', name: '测试', color: 'violet', sessionId: 's3' },
      { id: 'b4', name: '运营', color: 'orange', sessionId: 's4' },
    ],
    rooms: [
      {
        id: 'r1',
        name: '发布协作群',
        members: ['b1', 'b2', 'b3', 'b4'],
        admin: 'b1',
        mode: 'everyone',
        goal: { title: '完成改版', status: 'active', current: 0, stages: [{ id: 's1', title: '实施', status: 'active' }] },
        activeSpeakers: [{ botId: 'b2', status: 'running' }],
        log: [
          { seq: 1, from: 'b1', fromName: '主编', text: '第一条消息', ts: baseTs },
          { seq: 2, from: 'b1', fromName: '主编', text: '三分钟内同作者', ts: baseTs + 60_000 },
          { seq: 3, from: 'b1', fromName: '主编', text: '超过三分钟不合并', ts: baseTs + 300_000 },
          { seq: 4, from: 'b1', fromName: '主编', text: '发送失败提示', kind: 'failed', ts: baseTs + 330_000 },
        ],
      },
    ],
    sections: [],
    approvals: [
      { id: 'a1', roomId: 'r1', botId: 'b2', toolName: 'bash', reason: '审批项一', answerable: true },
      { id: 'a2', roomId: 'r1', botId: 'b3', toolName: 'edit_file', reason: '审批项二', answerable: true },
    ],
    roomSpeakers: {
      r1: [{ botId: 'b2', status: 'running' }],
    },
    pausedWorks: [
      { id: 'pw-1', ref: 'P1', roomId: 'r1', from: 'b1', to: 'b2', reason: 'room_delivery_unknown', at: baseTs },
      { id: 'pw-2', ref: 'P2', roomId: 'r1', from: 'b1', to: 'b3', reason: 'room_delivery_unknown', at: baseTs + 1000 },
    ],
    works: [],
    prefs: {},
  }
  const stableComposer = { draft: '', sending: false, failures: [], activeRequestId: null }
  const client = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    subscribeRoomComposer: () => () => {},
    getRoomComposer: () => stableComposer,
    setRoomDraft: (roomId, value) => draftUpdates.push({ roomId, value }),
    stopGroup: async (roomId, body) => { stoppedCalls.push({ roomId, body }); return { ok: true } },
    resolveApproval: async () => ({ ok: true }),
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

  // Single-row header: no legacy .omx-room-strip, clickable avatar cluster <=3
  assert.equal(h.container.querySelector('.omx-room-strip'), null)
  const trigger = h.container.querySelector('.omx-room-members-trigger')
  assert.ok(trigger)
  assert.equal(trigger.querySelectorAll('.omx-room-cluster-avatar').length, 3)

  // Open members popover -> Escape closes & restores focus
  await h.act(async () => { trigger.click() })
  await h.flush()
  const membersPop = h.dom.window.document.body.querySelector('.omx-room-members-popover')
  assert.ok(membersPop)
  assert.equal(membersPop.querySelectorAll('.omx-room-members-pop-row').length, 4)
  await h.act(async () => {
    h.dom.window.document.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await h.flush()
  assert.equal(h.dom.window.document.body.querySelector('.omx-room-members-popover'), null)
  assert.equal(h.dom.window.document.activeElement, trigger)

  // Consecutive-author 3-minute grouping; failed follow-up must stay ungrouped with visible failed badge
  const botMsgs = [...h.container.querySelectorAll('.omx-room-msg[data-role="bot"]')]
  assert.equal(botMsgs.length, 4)
  assert.equal(botMsgs[0].getAttribute('data-grouped'), null)
  assert.equal(botMsgs[1].getAttribute('data-grouped'), 'true')
  assert.equal(botMsgs[2].getAttribute('data-grouped'), null)
  assert.equal(botMsgs[3].getAttribute('data-grouped'), null)
  assert.match(botMsgs[3].querySelector('.omx-room-msg-head')?.textContent ?? '', /失败/)

  // Per-message reply inserts @name prefix
  const replyBtn = botMsgs[0].querySelector('.omx-room-reply-btn')
  assert.ok(replyBtn)
  await h.act(async () => { replyBtn.click() })
  assert.deepEqual(draftUpdates, [{ roomId: 'r1', value: '@主编 ' }])

  // Live-speaker inline stop row with per-speaker aria-label
  const liveRow = h.container.querySelector('.omx-room-live-speaker')
  assert.ok(liveRow)
  assert.match(liveRow.textContent, /研发 正在回复/)
  const stopDevBtn = liveRow.querySelector('button[aria-label="停止 研发"]')
  assert.ok(stopDevBtn)
  await h.act(async () => { stopDevBtn.click() })
  assert.deepEqual(stoppedCalls, [{ roomId: 'r1', body: { botId: 'b2' } }])

  // Floating jump-to-latest shows when scrolled >160px above bottom
  const scrollEl = h.container.querySelector('.omx-room-scroll')
  Object.defineProperty(scrollEl, 'scrollHeight', { value: 900, configurable: true })
  Object.defineProperty(scrollEl, 'clientHeight', { value: 400, configurable: true })
  scrollEl.scrollTop = 100
  await h.act(async () => { scrollEl.dispatchEvent(new h.dom.window.Event('scroll')) })
  const jumpBtn = h.container.querySelector('.omx-room-jump-latest')
  assert.ok(jumpBtn)
  await h.act(async () => { jumpBtn.click() })
  assert.equal(scrollEl.scrollTop, 900)
  assert.equal(h.container.querySelector('.omx-room-jump-latest'), null)

  // Composer-docked single-focus approval dock with 1 / 2 switcher; paused recovery cards stay simultaneously visible
  const dock = h.container.querySelector('.omx-room-approval-dock')
  assert.ok(dock)
  assert.equal(dock.querySelectorAll('.omx-approval-card').length, 1)
  assert.equal(dock.querySelectorAll('.omx-pause-card').length, 2)
  assert.match(dock.querySelector('.omx-dock-counter')?.textContent ?? '', /1 \/ 2/)
  assert.match(dock.textContent, /审批项一/)
  await h.act(async () => { dock.querySelector('button[aria-label="下一条"]').click() })
  assert.match(dock.querySelector('.omx-dock-counter')?.textContent ?? '', /2 \/ 2/)
  assert.match(dock.textContent, /审批项二/)
})

test('PR 2: RoomComposerApprovalDock resets busyKey/inFlight on room switch and native scroll hosts sticky jump-latest', async t => {
  const h = mountDom(t)
  let resolveFirst
  const makeSnap = (roomId, approvalId) => ({
    readOnly: false,
    bots: [{ id: 'b1', name: '主编', sessionId: 's1' }],
    rooms: [{ id: roomId, name: roomId, members: ['b1'], sessionId: `relay-${roomId}` }],
    approvals: [{ id: approvalId, roomId, botId: 'b1', toolName: 'bash', reason: `审批 ${approvalId}`, answerable: true }],
    pausedWorks: [],
  })
  const snap1 = makeSnap('r1', 'ap-1')
  const snap2 = makeSnap('r2', 'ap-2')
  let resolvedCalls = 0
  const client = {
    subscribe: () => () => {},
    getSnapshot: () => snap1,
    resolveApproval: id => {
      resolvedCalls += 1
      if (id === 'ap-1') return new Promise(r => { resolveFirst = r })
      return Promise.resolve({ ok: true })
    },
  }
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.RoomComposerApprovalDock, {
      t: h.t,
      sessionId: 'relay-r1',
      botsClient: client,
      useBots: sel => sel(snap1),
    }))
  })
  await h.flush()
  const allow1 = [...h.container.querySelectorAll('button')].find(b => b.textContent.trim() === '允许一次')
  await h.act(async () => { allow1.click() })
  assert.equal(resolvedCalls, 1)

  // Switch room while ap-1 request is still in flight -> ap-2 must remain enabled and actionable
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.RoomComposerApprovalDock, {
      t: h.t,
      sessionId: 'relay-r2',
      botsClient: client,
      useBots: sel => sel(snap2),
    }))
  })
  await h.flush()
  const allow2 = [...h.container.querySelectorAll('button')].find(b => b.textContent.trim() === '允许一次')
  assert.equal(allow2.disabled, false)
  await h.act(async () => { allow2.click() })
  assert.equal(resolvedCalls, 2)
  await h.act(async () => { resolveFirst({ ok: true }) })

  // Native host scroll mode places sticky jump-to-latest inside .omx-room-scroll-inner
  const nativeSnap = {
    readOnly: false,
    activeRoomId: 'r1',
    bots: [{ id: 'b1', name: '主编', color: 'blue', sessionId: 's1' }],
    rooms: [{
      id: 'r1',
      name: '原生群',
      members: ['b1'],
      sessionId: 'relay-r1',
      log: [{ seq: 1, from: 'b1', fromName: '主编', text: '测试消息', ts: Date.now() }],
    }],
    sections: [],
    approvals: [],
    pausedWorks: [],
    works: [],
    prefs: {},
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
  const stableComp = { draft: '', sending: false, failures: [], activeRequestId: null }
  const nativeClient = {
    subscribe: () => () => {},
    getSnapshot: () => nativeSnap,
    subscribeRoomComposer: () => () => {},
    getRoomComposer: () => stableComp,
    readCatalogs: async () => ({ models: [], agentPresets: [], permissions: { options: [] } }),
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
  const scrollHost = h.container.querySelector('[data-conversation-scroll="true"]')
  assert.ok(scrollHost)
  Object.defineProperty(scrollHost, 'scrollHeight', { value: 1200, configurable: true })
  Object.defineProperty(scrollHost, 'clientHeight', { value: 400, configurable: true })
  scrollHost.scrollTop = 100
  await h.act(async () => { scrollHost.dispatchEvent(new h.dom.window.Event('scroll')) })
  const stickyJump = scrollHost.querySelector('.omx-room-scroll-inner .omx-room-jump-latest-sticky')
  assert.ok(stickyJump)
  assert.equal(h.container.querySelector('.omx-room-jump-latest'), null)
})

test('PR 2: TaskActionDock gesture-hold freeze, >1 steer collapse, relative age, 1/N switcher, and quiet TaskHeaderBar pill', async t => {
  const h = mountDom(t)
  const now = Date.now()
  assert.equal(h.mod.formatRelativeAge(now - 20_000, h.t, now), '<1m')
  assert.equal(h.mod.formatRelativeAge(now - 150_000, h.t, now), '2m')
  assert.equal(h.mod.formatRelativeAge(now - 7_200_000, h.t, now), '2h')

  const makeSnap = (tasks, approvals) => ({
    readOnly: false,
    bots: [{ id: 'b1', name: '主编', sessionId: 's1', segments: [], tasks }],
    tasks: tasks.map(x => ({ ...x, botId: 'b1' })),
    works: [],
    recentStoppedWorks: [],
    pausedWorks: [],
    approvals,
    rooms: [],
    sections: [],
  })
  const initialTasks = [
    { id: 't1', title: '任务甲', status: 'running', sessionId: 'st1', segments: [], origin: 'task', updatedAt: now - 125_000 },
    { id: 't2', title: '任务乙', status: 'running', sessionId: 'st2', segments: [], origin: 'task', updatedAt: now - 15_000 },
  ]
  const approvals = [
    { id: 'a1', botId: 'b1', sessionId: 's1', toolName: 'bash', reason: '审批甲', answerable: true },
    { id: 'a2', botId: 'b1', sessionId: 's1', toolName: 'bash', reason: '审批乙', answerable: true },
  ]
  let currentSnap = makeSnap(initialTasks, approvals)
  const client = {
    subscribe: () => () => {},
    getSnapshot: () => currentSnap,
    sendTask: async () => ({ ok: true }),
    stopTask: async () => ({ ok: true }),
    resolveApproval: async () => ({ ok: true }),
  }
  const renderDock = snap => {
    currentSnap = snap
    return h.root.render(h.React.createElement(h.mod.TaskActionDock, {
      t: h.t,
      sessionId: 's1',
      useBots: sel => sel(currentSnap),
      botsClient: client,
      openSession: () => {},
    }))
  }

  await h.act(async () => { renderDock(makeSnap(initialTasks, approvals)) })
  await h.flush()

  // 1/2 approval switcher
  assert.equal(h.container.querySelectorAll('.omx-approval-card').length, 1)
  assert.match(h.container.querySelector('.omx-dock-counter')?.textContent ?? '', /1 \/ 2/)
  await h.act(async () => { h.container.querySelector('button[aria-label="下一条"]').click() })
  assert.match(h.container.textContent, /审批乙/)

  // Open Worker Dock popover -> active tasks sort by recency (乙 <1m before 甲 2m) and collapse follow-up behind '插话'
  await h.act(async () => { h.container.querySelector('.omx-worker-dock-pill').click() })
  await h.flush()
  const pop = h.dom.window.document.body.querySelector('.omx-worker-dock-popover')
  assert.ok(pop)
  assert.equal(pop.querySelector('input[placeholder="输入追问或纠偏指令"]'), null)
  const ages = [...pop.querySelectorAll('.omx-worker-age')].map(el => el.textContent.trim())
  assert.deepEqual(ages, ['<1m', '2m'])
  const steerBtn = [...pop.querySelectorAll('button')].find(b => b.textContent.trim() === '插话')
  assert.ok(steerBtn)
  await h.act(async () => { steerBtn.click() })
  assert.ok(pop.querySelector('input[placeholder="输入追问或纠偏指令"]'))

  // Gesture-hold freeze keeps initial task order while hovered even when 任务甲 becomes newer
  await h.act(async () => { pop.dispatchEvent(new h.dom.window.MouseEvent('mouseover', { bubbles: true })) })
  const reorderedTasks = [
    { ...initialTasks[0], updatedAt: now - 1_000 },
    initialTasks[1],
  ]
  await h.act(async () => { renderDock(makeSnap(reorderedTasks, approvals)) })
  await h.flush()
  const namesWhileHeld = [...pop.querySelectorAll('.omx-worker-row-compact .omx-task-name')].map(el => el.textContent.trim())
  assert.deepEqual(namesWhileHeld, ['任务乙', '任务甲'])

  // Closing via pill toggle and reopening resets gesture-hold flags and flushes live order
  await h.act(async () => { h.container.querySelector('.omx-worker-dock-pill').click() })
  await h.flush()
  assert.equal(h.dom.window.document.body.querySelector('.omx-worker-dock-popover'), null)
  await h.act(async () => { h.container.querySelector('.omx-worker-dock-pill').click() })
  await h.flush()
  const reopenedPop = h.dom.window.document.body.querySelector('.omx-worker-dock-popover')
  const namesAfterReopen = [...reopenedPop.querySelectorAll('.omx-worker-row-compact .omx-task-name')].map(el => el.textContent.trim())
  assert.deepEqual(namesAfterReopen, ['任务甲', '任务乙'])

  // Quiet ghost TaskHeaderBar pill when urgentCount === 0
  const quietSnap = makeSnap(initialTasks, [])
  currentSnap = quietSnap
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.TaskHeaderBar, {
      t: h.t,
      sessionId: 's1',
      useBots: sel => sel(quietSnap),
      useSessionStatus: sel => sel(new Map()),
      botsClient: client,
      openSession: () => {},
    }))
  })
  await h.flush()
  const headerPill = h.container.querySelector('.omx-task-pill')
  assert.ok(headerPill)
  assert.match(headerPill.className, /ghost/)
})

test('PR 2: popovers, styles.css, SPDX, and paired locales stay compliant with DESIGN.md v3.0', () => {
  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  const pickerSrc = readFileSync(join(here, 'GroupReplyPicker.jsx'), 'utf8')
  assert.match(pickerSrc, /SPDX-License-Identifier:\s*AGPL-3\.0-only/)
  for (const sel of ['.omx-room-members-popover', '.omx-reply-picker-popover']) {
    const re = new RegExp(`${sel.replace('.', '\\.')}\\s*\\{[^}]*background:\\s*var\\(--dsw-alias-bg-layer-2,\\s*var\\(--dsw-alias-bg-base\\)\\)`, 's')
    assert.match(css, re, `${sel} must use opaque --dsw-alias-bg-layer-2 fallback`)
  }
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(/i.test(css), false)
  assert.equal(/backdrop-filter/i.test(css), false)
  assert.equal(/transition\s*:\s*all\b/i.test(css), false)
  assert.equal(/background:\s*var\(--dsw-alias-bg-layer-1\)/.test(css), false)
  assert.equal([...Object.values(zh), ...Object.values(en)].some((v) => String(v).includes('\u00b7')), false)
  const keys = [
    'replyToLabel', 'replyPickerTitle', 'replyPickerAll', 'replyPickerAllHint',
    'roomMembersTriggerLabel', 'roomMemberIdle', 'roomMemberMentionAction', 'roomOpenSettings',
    'roomReplyAction', 'roomLiveSpeakerRunning', 'roomJumpToLatest', 'dockSwitcherPrev',
    'dockSwitcherNext', 'dockSwitcherCounter', 'workerDockSteerToggle',
    'workerAgeJustNow', 'workerAgeMinutes', 'workerAgeHours',
  ]
  for (const key of keys) {
    assert.ok(key in zh, `locale key ${key} must exist in zh`)
    assert.ok(key in en, `locale key ${key} must exist in en`)
  }
})
