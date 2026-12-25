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

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../..')
const require = createRequire(import.meta.url)

async function compileWaveBBundle() {
  const katexCssStub = {
    name: 'katex-css-stub-wave-b',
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
        export { MentionInput } from './MentionInput.jsx'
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

const BUNDLE_CODE = await compileWaveBBundle()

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

function makeRoomClient({
  snapshot,
  readRoomRows = async () => ({ rows: [], hasMore: false }),
  subscribeRoomEvents,
  setRoomDraft = () => {},
  stopGroup = async () => ({ ok: true }),
  composer = { draft: '', sending: false, failures: [], activeRequestId: null },
}) {
  return {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    subscribeRoomComposer: () => () => {},
    getRoomComposer: () => composer,
    readRoomRows,
    subscribeRoomEvents,
    setRoomDraft,
    stopGroup,
    readCatalogs: async () => ({ models: [], agentPresets: [], permissions: { options: [] } }),
  }
}

test('Wave B: styles.css and locales.js invariants', () => {
  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  const localesSrc = readFileSync(join(here, 'locales.js'), 'utf8')

  const requiredKeys = [
    'roomJumpToLatestUnread',
    'groupEmptyHint',
    'roomNoBotAsked',
    'roomPassGroupSummary',
    'roomDateToday',
    'roomDateYesterday',
    'roomLiveTool',
  ]
  for (const key of requiredKeys) {
    const matches = localesSrc.match(new RegExp(`^\\s*${key}:`, 'gm')) ?? []
    assert.equal(matches.length, 2, `locale key ${key} must exist in both zh and en`)
  }
  assert.equal(localesSrc.includes('\u00b7'), false)

  assert.match(css, /\.omx-room-code\s*\{[^}]*font-family:[^}]*SF Mono[^}]*\}/s)
  assert.match(css, /\.omx-room-code\s*\{[^}]*border-radius:\s*var\(--dsw-radius-xs,\s*4px\)/s)
  assert.match(css, /\.omx-room-inline-code\s*\{[^}]*font-family:[^}]*SF Mono[^}]*\}/s)
  assert.match(css, /\.omx-room-inline-code\s*\{[^}]*border-radius:\s*var\(--dsw-radius-xs,\s*4px\)/s)
  assert.match(css, /\.omx-room-notice-toggle-text\s*\{[^}]*height:\s*auto;[^}]*white-space:\s*normal;/s)
  assert.match(css, /\.omx-room-live-speaker\s*\{[^}]*flex-wrap:\s*wrap;/s)
  const liveSpeakerBlock = css.match(/\.omx-room-live-speaker\s*\{([^}]*)\}/s)?.[1] ?? ''
  assert.equal(/corner-shape:\s*round/.test(liveSpeakerBlock), false)
  assert.match(css, /\.omx-room-live-dot\s*\{[^}]*background:\s*var\(--omx-state-running\);[^}]*animation:\s*omx-room-pulse/s)
  assert.match(css, /\.omx-room-failed-detail\s*\{[^}]*color:\s*var\(--dsw-alias-state-error-primary\);/s)
  assert.equal(/\.omx-room-failed-detail\s*\{[^}]*state-error-secondary/s.test(css), false)
  assert.match(css, /@keyframes\s+omx-room-pulse\b/)
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.omx-room-live-dot[^}]*\.omx-room-skeleton-line[^}]*animation:\s*none;/s)
  assert.ok(css.indexOf('.omx-room-delegations-card') > css.indexOf('.omx-perm-trigger'))

  assert.equal(/font-size:\s*1[01]px/.test(css), false)
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(/i.test(css), false)
  assert.equal(/backdrop-filter/i.test(css), false)
  assert.equal(/transition\s*:\s*all\b/i.test(css), false)
  assert.equal(/background:\s*var\(--dsw-alias-bg-layer-1\)/.test(css), false)
})

test('Wave B: RoomMarkdownWithMentions renders GFM table, wraps outside @mentions, skips code/pre, and cleans up on update/unmount', async t => {
  const h = mountDom(t)
  const mdText = [
    '请 @研发 复核下方数据，忽略 `@研发` 行内代码。',
    '',
    '| 指标 | 目标 |',
    '| --- | --- |',
    '| 时延 | 120ms |',
    '',
    '```txt',
    'echo @研发',
    '```',
  ].join('\n')
  const rows = [{
    seq: 1,
    from: 'b1',
    fromName: '主编',
    route: { kind: 'visible' },
    text: mdText,
    ts: 1_700_000_000_000,
  }]
  const makeSnap = (botList, roomRows) => ({
    readOnly: false,
    activeRoomId: 'r1',
    bots: botList,
    rooms: [{ id: 'r1', name: '设计群', members: botList.map(b => b.id), mode: 'everyone', log: roomRows }],
    sections: [],
    approvals: [],
    pausedWorks: [],
    works: [],
    roomSpeakers: {},
    prefs: {},
  })
  const baseBots = [
    { id: 'b1', name: '主编', color: 'blue', sessionId: 's1' },
    { id: 'b2', name: '研发', color: 'green', sessionId: 's2' },
  ]
  const snap1 = makeSnap(baseBots, rows)
  const client1 = makeRoomClient({ snapshot: snap1, readRoomRows: async () => ({ rows, hasMore: false }) })
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.GroupChatView, {
      t: h.t,
      useBots: sel => sel(snap1),
      botsClient: client1,
      readCatalogs: client1.readCatalogs,
      openSession: () => {},
    }))
  })
  await h.flush()

  const botRow = h.container.querySelector('.omx-room-msg[data-role="bot"]')
  assert.ok(botRow)
  assert.ok(botRow.querySelector('table'), 'Bot reply mixing @mention and GFM table must render <table>')
  const marks = [...botRow.querySelectorAll('mark.omx-room-mention[data-zero-echo="true"]')]
  assert.equal(marks.length, 1, 'Only @mention outside code/pre should be wrapped')
  assert.equal(marks[0].textContent, '@研发')
  assert.match(marks[0].getAttribute('title') ?? '', /视觉提及/)
  for (const codeEl of botRow.querySelectorAll('code, pre')) {
    assert.equal(codeEl.querySelector('mark.omx-room-mention'), null, 'code/pre nodes must never contain mention marks')
  }

  // Update text & member list — must re-decorate cleanly without React NotFoundError
  const updatedBots = [
    { id: 'b1', name: '主编', color: 'blue', sessionId: 's1' },
    { id: 'b2', name: '研发', color: 'green', sessionId: 's2' },
    { id: 'b3', name: '设计', color: 'amber', sessionId: 's3' },
  ]
  const updatedRows = [{
    ...rows[0],
    text: '已同步给 @研发 与 @设计，保持 `@设计` 不变。',
  }]
  const snap2 = makeSnap(updatedBots, updatedRows)
  const client2 = makeRoomClient({ snapshot: snap2, readRoomRows: async () => ({ rows: updatedRows, hasMore: false }) })
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.GroupChatView, {
      t: h.t,
      useBots: sel => sel(snap2),
      botsClient: client2,
      readCatalogs: client2.readCatalogs,
      openSession: () => {},
    }))
  })
  await h.flush()
  const updatedMarks = [...h.container.querySelectorAll('.omx-room-msg[data-role="bot"] mark.omx-room-mention[data-zero-echo="true"]')]
  assert.deepEqual(updatedMarks.map(m => m.textContent), ['@研发', '@设计'])

  // Switching locale labels remounts RoomMarkdownWithMentions cleanly without NotFoundError
  const enT = makeTranslator(h.mod.en)
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.GroupChatView, {
      t: enT,
      useBots: sel => sel(snap2),
      botsClient: client2,
      readCatalogs: client2.readCatalogs,
      openSession: () => {},
    }))
  })
  await h.flush()
  const enMarks = [...h.container.querySelectorAll('.omx-room-msg[data-role="bot"] mark.omx-room-mention[data-zero-echo="true"]')]
  assert.deepEqual(enMarks.map(m => m.textContent), ['@研发', '@设计'])
})

test('Wave B: empty room starter pills cap at 4, notice text toggles with distinct accessible names, and loading skeleton renders', async t => {
  const h = mountDom(t)
  const drafts = []
  let resolveRows
  const bots = Array.from({ length: 5 }, (_, i) => ({
    id: `b${i + 1}`,
    name: `成员${i + 1}`,
    color: 'blue',
    sessionId: `s${i + 1}`,
  }))
  const snapshot = {
    readOnly: false,
    activeRoomId: 'r-empty',
    bots,
    rooms: [{
      id: 'r-empty',
      name: '空群',
      notice: '本周五前冻结发布分支并补充回归结果。',
      members: bots.map(b => b.id),
      mode: 'everyone',
    }],
    sections: [],
    approvals: [],
    pausedWorks: [],
    works: [],
    roomSpeakers: {},
    prefs: {},
  }
  const client = makeRoomClient({
    snapshot,
    readRoomRows: () => new Promise(resolve => { resolveRows = resolve }),
    setRoomDraft: (roomId, val) => drafts.push({ roomId, val }),
  })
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

  // Loading skeleton visible while pending
  assert.ok(h.container.querySelector('.omx-room-loading-skeleton[role="status"]'))

  // Resolve empty rows -> starters appear capped at 4
  await h.act(async () => { resolveRows({ rows: [], hasMore: false }) })
  await h.flush()
  const starterBtns = [...h.container.querySelectorAll('.omx-room-empty-starters button')]
  assert.equal(starterBtns.length, 4)
  assert.match(starterBtns[0].textContent, /@成员1/)
  await h.act(async () => { starterBtns[1].click() })
  assert.deepEqual(drafts, [{ roomId: 'r-empty', val: '@成员2 ' }])

  // Notice bar has two distinct toggle controls with distinct accessible names
  const noticeBar = h.container.querySelector('.omx-room-notice-bar')
  assert.ok(noticeBar)
  const noticeBtns = [...noticeBar.querySelectorAll('button')]
  assert.equal(noticeBtns.length, 2)
  assert.equal(noticeBtns[0].getAttribute('aria-label'), null)
  assert.equal(noticeBtns[0].textContent.trim(), '群公告')
  assert.equal(noticeBtns[1].getAttribute('aria-label'), null)
  assert.match(noticeBtns[1].textContent, /本周五前冻结发布分支/)
  assert.equal(noticeBtns[1].getAttribute('title'), '展开公告')
  assert.equal(noticeBtns[1].getAttribute('aria-expanded'), 'false')
  await h.act(async () => { noticeBtns[1].click() })
  assert.equal(noticeBar.querySelector('.omx-room-notice-text').getAttribute('data-expanded'), 'true')
  assert.equal(noticeBtns[1].getAttribute('title'), '收起公告')
  assert.equal(noticeBtns[1].getAttribute('aria-expanded'), 'true')
})

test('Wave B: deterministic unasked owner hint handles visible/empty-invite routes and avoids historical flicker', async t => {
  const h = mountDom(t)
  const rows = [
    { seq: 1, from: 'user', text: '仅记录一下', route: { kind: 'visible' }, ts: 1_700_000_001_000 },
    { seq: 2, from: 'user', text: '旧 note 路由', route: { kind: 'note' }, ts: 1_700_000_001_500 },
    { seq: 3, from: 'user', text: '空邀请', route: { kind: 'invite', to: [] }, ts: 1_700_000_002_000 },
    { seq: 4, from: 'user', text: '已点名', route: { kind: 'invite', to: ['b1'] }, ts: 1_700_000_003_000 },
    { seq: 5, from: 'b1', fromName: '研发', text: '收到', ts: 1_700_000_004_000 },
    { seq: 6, from: 'user', text: '当前正在回复', route: { kind: 'visible' }, ts: 1_700_000_005_000 },
  ]
  const snapshot = {
    readOnly: false,
    activeRoomId: 'r1',
    bots: [{ id: 'b1', name: '研发', color: 'blue', sessionId: 's1' }],
    rooms: [{ id: 'r1', name: '路由群', members: ['b1'], mode: 'everyone', log: rows }],
    sections: [],
    approvals: [],
    pausedWorks: [],
    works: [],
    roomSpeakers: { r1: [{ botId: 'b1', status: 'running', startedAt: Date.now() - 5000 }] },
    prefs: {},
  }
  const client = makeRoomClient({ snapshot, readRoomRows: async () => ({ rows, hasMore: false }) })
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
  const unaskedRows = [...h.container.querySelectorAll('.omx-room-msg[data-role="user"]')]
    .filter(li => li.querySelector('[data-group-unasked="true"]'))
    .map(li => li.getAttribute('data-seq'))
  assert.deepEqual(unaskedRows, ['1', '2', '3'], 'Historical visible/note/empty-invite rows stay hinted during active reply while latest active row stays suppressed')
})

test('Wave B: enriched live speaker strip displays avatar, active tool, elapsed age, and per-speaker stop', async t => {
  const h = mountDom(t)
  const stoppedCalls = []
  const snapshot = {
    readOnly: false,
    activeRoomId: 'r1',
    bots: [{ id: 'b1', name: '研发', color: 'blue', sessionId: 's1' }],
    rooms: [{ id: 'r1', name: '状态群', members: ['b1'], mode: 'everyone', log: [{ seq: 1, from: 'user', text: 'hi', ts: Date.now() }] }],
    sections: [],
    approvals: [],
    pausedWorks: [],
    works: [
      { workId: 'w-other', roomId: 'r1', toBotId: 'b2', status: 'running', liveTool: { name: 'wrong_bot' } },
      { workId: 'w-done', roomId: 'r1', toBotId: 'b1', status: 'done', liveTool: { name: 'finished_tool' } },
      { workId: 'w1', roomId: 'r1', toBotId: 'b1', status: 'running', liveTool: { name: 'bash' } },
    ],
    roomSpeakers: { r1: [{ botId: 'b1', workId: 'w1', status: 'running', startedAt: Date.now() - 185_000 }] },
    prefs: {},
  }
  const client = makeRoomClient({
    snapshot,
    readRoomRows: async () => ({ rows: snapshot.rooms[0].log, hasMore: false }),
    stopGroup: async (roomId, payload) => { stoppedCalls.push({ roomId, payload }); return { ok: true } },
  })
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
  const bar = h.container.querySelector('.omx-room-live-speaker')
  assert.ok(bar)
  assert.ok(bar.querySelector('.omx-room-live-dot'))
  assert.ok(bar.querySelector('.omx-room-live-avatar'))
  assert.match(bar.textContent, /正在调用 bash/)
  assert.doesNotMatch(bar.textContent, /wrong_bot|finished_tool/)
  assert.match(bar.querySelector('.omx-room-live-age')?.textContent ?? '', /3m/)
  const stopBtn = [...bar.querySelectorAll('button')].find(b => b.textContent.includes('停止'))
  assert.ok(stopBtn)
  await h.act(async () => { stopBtn.click() })
  assert.deepEqual(stoppedCalls, [{ roomId: 'r1', payload: { botId: 'b1' } }])
})

test('Wave B: loadEarlier preserves scroll anchor and unread count updates on both fallback and native sticky jump buttons', async t => {
  const h = mountDom(t)
  const initialRows = Array.from({ length: 10 }, (_, idx) => ({
    seq: idx + 3,
    from: 'b1',
    fromName: '研发',
    text: `消息 ${idx + 3}`,
    ts: 1_700_000_000_000 + idx * 1000,
  }))
  let roomEventCb
  const snapshot = {
    readOnly: false,
    activeRoomId: 'r1',
    bots: [{ id: 'b1', name: '研发', color: 'blue', sessionId: 's1' }],
    rooms: [{ id: 'r1', name: '滚动群', members: ['b1'], mode: 'everyone' }],
    sections: [],
    approvals: [],
    pausedWorks: [],
    works: [],
    roomSpeakers: {},
    prefs: {},
  }
  const client = makeRoomClient({
    snapshot,
    readRoomRows: async (_id, opts) => {
      if (opts?.beforeSeq) {
        return {
          rows: [
            { seq: 1, from: 'b1', fromName: '研发', text: '更早 1', ts: 1_699_999_998_000 },
            { seq: 2, from: 'b1', fromName: '研发', text: '更早 2', ts: 1_699_999_999_000 },
          ],
          hasMore: false,
        }
      }
      return { rows: initialRows, hasMore: true }
    },
    subscribeRoomEvents: cb => { roomEventCb = cb; return () => {} },
  })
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

  // Click loadEarlier, emit a live room-row while loadEarlier is in flight, then resolve older rows
  let resolveEarlier
  const raceClient = makeRoomClient({
    snapshot,
    readRoomRows: (_id, opts) => {
      if (opts?.beforeSeq) {
        return new Promise(resolve => { resolveEarlier = resolve })
      }
      return Promise.resolve({ rows: initialRows, hasMore: true })
    },
    subscribeRoomEvents: cb => { roomEventCb = cb; return () => {} },
  })
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.GroupChatView, {
      t: h.t,
      useBots: sel => sel(snapshot),
      botsClient: raceClient,
      readCatalogs: raceClient.readCatalogs,
      openSession: () => {},
    }))
  })
  await h.flush()

  const scrollEl = h.container.querySelector('.omx-room-scroll')
  assert.ok(scrollEl)
  Object.defineProperty(scrollEl, 'scrollHeight', {
    get() { return 1000 + scrollEl.querySelectorAll('ol.omx-room-messages > li').length * 100 },
    configurable: true,
  })
  Object.defineProperty(scrollEl, 'clientHeight', { value: 400, configurable: true })
  // Scroll up far from bottom (dist = 2000 - 500 - 400 = 1100 > threshold)
  await h.act(async () => {
    scrollEl.scrollTop = 500
    scrollEl.dispatchEvent(new h.dom.window.Event('scroll'))
  })
  await h.flush()
  assert.ok(h.container.querySelector('.omx-room-jump-latest'))

  const loadMoreBtn = [...h.container.querySelectorAll('.omx-room-load-more button')][0]
  assert.ok(loadMoreBtn)
  await h.act(async () => { loadMoreBtn.click() })
  // Live row 13 arrives BEFORE loadEarlier resolves -> unread increments to 1
  await h.act(async () => {
    roomEventCb({ roomId: 'r1', type: 'room-row', row: { seq: 13, from: 'b1', fromName: '研发', text: '新消息 13', ts: 1_700_000_020_000 } })
  })
  await h.flush()
  assert.equal(h.container.querySelector('.omx-room-jump-latest')?.textContent?.trim(), '回到最新 (1)')
  // Resolve 2 older rows (seq 1, 2) -> scrollTop shifts by height delta (200px) and unread stays 1 (not swallowed)
  await h.act(async () => {
    resolveEarlier({
      rows: [
        { seq: 1, from: 'b1', fromName: '研发', text: '更早 1', ts: 1_699_999_998_000 },
        { seq: 2, from: 'b1', fromName: '研发', text: '更早 2', ts: 1_699_999_999_000 },
      ],
      hasMore: false,
    })
  })
  await h.flush()
  assert.equal(scrollEl.scrollTop, 700, 'scrollTop must shift by exact height delta (200px) without jumping to bottom')
  assert.equal(h.container.querySelector('.omx-room-jump-latest')?.textContent?.trim(), '回到最新 (1)')

  // Emit another live row while scrolled up -> unread counts up to (2)
  await h.act(async () => {
    roomEventCb({ roomId: 'r1', type: 'room-row', row: { seq: 14, from: 'b1', fromName: '研发', text: '新消息 14', ts: 1_700_000_021_000 } })
  })
  await h.flush()
  assert.equal(h.container.querySelector('.omx-room-jump-latest')?.textContent?.trim(), '回到最新 (2)')

  // Click jump button -> jumps to bottom (2400) and resets unread counter
  await h.act(async () => { h.container.querySelector('.omx-room-jump-latest').click() })
  await h.flush()
  assert.equal(scrollEl.scrollTop, 2400)
  assert.equal(h.container.querySelector('.omx-room-jump-latest'), null)
  await h.act(async () => {
    scrollEl.scrollTop = 500
    scrollEl.dispatchEvent(new h.dom.window.Event('scroll'))
  })
  await h.flush()
  assert.equal(h.container.querySelector('.omx-room-jump-latest')?.textContent?.trim(), '回到最新')

  // Native sticky jump button also displays unread count
  let nativeEventCb
  const nativeSnap = {
    ...snapshot,
    rooms: [{ id: 'r1', name: '原生滚动群', members: ['b1'], mode: 'everyone', sessionId: 'relay-r1', log: initialRows }],
  }
  const fakeSession = { getSnapshot: () => ({ openState: 'open' }), subscribe: () => () => {} }
  const fakeSessions = {
    retain: () => ({ sessionId: 'relay-r1', ready: Promise.resolve({ session: fakeSession }), release: () => {} }),
    list: { getSnapshot: () => ({ byId: { 'relay-r1': {} } }), subscribe: () => () => {} },
    refresh: async () => {},
  }
  const nativeClient = makeRoomClient({
    snapshot: nativeSnap,
    readRoomRows: async () => ({ rows: initialRows, hasMore: false }),
    subscribeRoomEvents: cb => { nativeEventCb = cb; return () => {} },
  })
  await h.act(async () => {
    h.root.render(h.React.createElement(h.mod.GroupChatView, {
      t: h.t,
      useBots: sel => sel(nativeSnap),
      botsClient: nativeClient,
      readCatalogs: nativeClient.readCatalogs,
      openSession: () => {},
      SessionProvider: ({ children }) => children,
      sessions: fakeSessions,
      renderSlot: () => h.React.createElement('div', { 'data-conversation-scroll': 'true' }, h.React.createElement(h.mod.RoomTranscriptViews)),
    }))
  })
  await h.flush()
  const nativeScroll = h.container.querySelector('[data-conversation-scroll]')
  Object.defineProperty(nativeScroll, 'scrollHeight', {
    get() { return 1000 + nativeScroll.querySelectorAll('ol.omx-room-messages > li').length * 100 },
    configurable: true,
  })
  Object.defineProperty(nativeScroll, 'clientHeight', { value: 400, configurable: true })
  await h.act(async () => {
    nativeScroll.scrollTop = 200
    nativeScroll.dispatchEvent(new h.dom.window.Event('scroll'))
  })
  await h.flush()
  await h.act(async () => {
    nativeEventCb({ roomId: 'r1', type: 'room-row', row: { seq: 15, from: 'b1', fromName: '研发', text: '原生新消息', ts: 1_700_000_030_000 } })
  })
  await h.flush()
  assert.equal(h.container.querySelector('.omx-room-jump-latest-sticky')?.textContent?.trim(), '回到最新 (1)')
})

test('Wave B: date separators, failed Bot error detail, consecutive [PASS] collapse, and <960px resize closing GroupDrawer', async t => {
  const h = mountDom(t)
  const prevWidthDesc = Object.getOwnPropertyDescriptor(h.dom.window, 'innerWidth')
  Object.defineProperty(h.dom.window, 'innerWidth', { value: 1280, configurable: true, writable: true })
  t.after(() => {
    if (prevWidthDesc) Object.defineProperty(h.dom.window, 'innerWidth', prevWidthDesc)
  })
  const now = Date.now()
  const twoDaysAgo = now - 2 * 86_400_000
  const yesterday = now - 86_400_000
  const rows = [
    { seq: 1, from: 'b1', fromName: '研发', text: '两天前消息', ts: twoDaysAgo },
    { seq: 2, from: 'b1', fromName: '研发', text: '昨天消息', ts: yesterday },
    { seq: 3, from: 'b2', fromName: '设计', text: '[PASS]', passed: true, ts: yesterday + 1000 },
    { seq: 4, from: 'b1', fromName: '研发', text: '[PASS]', passed: true, ts: yesterday + 2000 },
    { seq: 5, from: 'b1', fromName: '研发', text: '今天回复', ts: now - 5000 },
    { seq: 6, from: 'b2', fromName: '设计', text: '[PASS]', passed: true, ts: now - 4000 },
    { seq: 7, from: 'b1', fromName: '研发', text: '[Error: 模型超时]', kind: 'failed', error: '模型超时', ts: now - 3000 },
  ]
  const snapshot = {
    readOnly: false,
    activeRoomId: 'r1',
    bots: [
      { id: 'b1', name: '研发', color: 'blue', sessionId: 's1' },
      { id: 'b2', name: '设计', color: 'amber', sessionId: 's2' },
    ],
    rooms: [{ id: 'r1', name: '综合群', members: ['b1', 'b2'], mode: 'everyone', log: rows }],
    sections: [],
    approvals: [],
    pausedWorks: [],
    works: [],
    roomSpeakers: {},
    prefs: {},
  }
  const client = makeRoomClient({ snapshot, readRoomRows: async () => ({ rows, hasMore: false }) })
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

  // Multi-day separators
  const seps = [...h.container.querySelectorAll('li.omx-room-date-sep')].map(el => el.textContent.trim())
  assert.deepEqual(seps, ['昨天', '今天'])

  // Failed Bot error detail renders once without echoing Host [Error: ...] wrapper text
  const failRow = h.container.querySelector('li.omx-room-msg[data-seq="7"]')
  const failDetail = failRow?.querySelector('p.omx-room-failed-detail[role="alert"]')
  assert.ok(failDetail)
  assert.equal(failDetail.textContent.trim(), '模型超时')
  assert.equal(failRow.querySelector('.omx-room-msg-body').textContent.trim(), '模型超时')

  // Consecutive >=2 [PASS] collapsed; single [PASS] remains inline
  const passGroup = h.container.querySelector('li.omx-room-event-group[data-room-event="pass-group"]')
  assert.ok(passGroup)
  assert.match(passGroup.textContent, /2 位成员已跳过本轮发言/)
  assert.equal(h.container.querySelectorAll('li.omx-room-event[data-room-event="pass"]').length, 1)
  const toggleBtn = passGroup.querySelector('button')
  await h.act(async () => { toggleBtn.click() })
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true')
  assert.equal(h.container.querySelectorAll('li.omx-room-event[data-room-event="pass"]').length, 3)

  // Resize from 1280 -> 800 closes GroupDrawer
  const drawerBtn = h.container.querySelector(`button[aria-label="${h.t('openGroupDrawer')}"], button[aria-label="${h.t('closeGroupDrawer')}"]`)
  assert.ok(drawerBtn)
  if (drawerBtn.getAttribute('aria-expanded') !== 'true') {
    await h.act(async () => { drawerBtn.click() })
    await h.flush()
  }
  assert.equal(drawerBtn.getAttribute('aria-expanded'), 'true')
  await h.act(async () => {
    h.dom.window.innerWidth = 800
    h.dom.window.dispatchEvent(new h.dom.window.Event('resize'))
  })
  await h.flush()
  assert.equal(drawerBtn.getAttribute('aria-expanded'), 'false')
})

test('Wave B: GroupReplyPicker and MentionInput measure popover offsetHeight, prevent @ button blur, and keep focus on member refresh', async t => {
  const h = mountDom(t)
  const origOffsetHeight = Object.getOwnPropertyDescriptor(h.dom.window.HTMLElement.prototype, 'offsetHeight')
  const origRect = h.dom.window.HTMLElement.prototype.getBoundingClientRect
  Object.defineProperty(h.dom.window.HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() {
      if (this.classList?.contains('omx-reply-picker-popover')) return 132
      if (this.classList?.contains('omx-mention-popover')) return 116
      return 0
    },
  })
  h.dom.window.HTMLElement.prototype.getBoundingClientRect = function rect() {
    if (this.classList?.contains('omx-reply-picker-trigger')) {
      return { top: 500, bottom: 532, left: 40, right: 200, width: 160, height: 32 }
    }
    if (this.classList?.contains('omx-room-textarea') || this.parentElement?.classList?.contains('omx-room-composer')) {
      return { top: 500, bottom: 540, left: 40, right: 320, width: 280, height: 40 }
    }
    return origRect.call(this)
  }
  t.after(() => {
    if (origOffsetHeight) Object.defineProperty(h.dom.window.HTMLElement.prototype, 'offsetHeight', origOffsetHeight)
    else delete h.dom.window.HTMLElement.prototype.offsetHeight
    h.dom.window.HTMLElement.prototype.getBoundingClientRect = origRect
  })

  // 1. GroupReplyPicker uses measured 132px height (500 - 132 - 6 = 362px)
  const renderPicker = members => h.root.render(h.React.createElement(h.mod.GroupReplyPicker, {
    value: '',
    members,
    replyMode: 'everyone',
    onSelectTarget: () => {},
    t: h.t,
  }))
  await h.act(async () => { renderPicker([{ id: 'b1', name: '主编' }, { id: 'b2', name: '研发' }]) })
  await h.flush()
  await h.act(async () => { h.container.querySelector('.omx-reply-picker-trigger').click() })
  await h.flush()
  const replyPop = h.dom.window.document.body.querySelector('.omx-reply-picker-popover')
  assert.ok(replyPop)
  assert.equal(replyPop.style.getPropertyValue('--omnimux-bots-popover-top'), '362px')

  // Focus 2nd option, add a 3rd member -> focus must remain on 2nd option
  const opts = [...replyPop.querySelectorAll('button')]
  assert.ok(opts.length >= 2)
  await h.act(async () => { opts[1].focus() })
  assert.equal(h.dom.window.document.activeElement, opts[1])
  await h.act(async () => { renderPicker([{ id: 'b1', name: '主编' }, { id: 'b2', name: '研发' }, { id: 'b3', name: '设计' }]) })
  await h.flush()
  assert.equal(h.dom.window.document.activeElement, opts[1], 'background members.length refresh must not steal focus back to item 0')

  // 2. MentionInput @ button prevents default on mousedown and uses measured 116px height (500 - 116 - 8 = 376px)
  function ControlledMention() {
    const [val, setVal] = h.React.useState('')
    return h.React.createElement(h.mod.MentionInput, {
      value: val,
      onChange: setVal,
      onSend: () => {},
      members: [{ id: 'b1', name: '研发' }],
      t: h.t,
    })
  }
  await h.act(async () => {
    h.root.render(h.React.createElement(ControlledMention))
  })
  await h.flush()
  const atBtn = h.container.querySelector('.omx-room-mention-trigger')
  assert.ok(atBtn)
  const mouseDownEv = new h.dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true })
  atBtn.dispatchEvent(mouseDownEv)
  assert.equal(mouseDownEv.defaultPrevented, true, '@ trigger button mousedown must prevent default to avoid textarea blur')
  await h.act(async () => { atBtn.click() })
  await h.flush()
  const mentionPop = h.dom.window.document.body.querySelector('.omx-mention-popover')
  assert.ok(mentionPop)
  assert.equal(mentionPop.style.getPropertyValue('--omnimux-bots-popover-top'), '376px')
})
