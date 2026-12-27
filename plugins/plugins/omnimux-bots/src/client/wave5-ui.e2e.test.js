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
import { foldSearchText, matchesBotSearch } from './sidebar-search.js'
import { formatGroupSubtitle } from './sidebar-order.js'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../..')
const require = createRequire(import.meta.url)

async function compileWave5Bundle() {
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
        export { AttentionInbox, resetAttentionInboxFilterForTest } from './AttentionInbox.jsx'
        export { TaskActionDock, WorkerLiveMeta } from './TaskHeaderBar.jsx'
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

const BUNDLE_CODE = await compileWave5Bundle()

function mountWave5(t) {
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
  setGlobal('window', dom.window)
  setGlobal('document', dom.window.document)
  setGlobal('HTMLElement', dom.window.HTMLElement)
  setGlobal('Node', dom.window.Node)
  setGlobal('Event', dom.window.Event)
  setGlobal('MouseEvent', dom.window.MouseEvent)
  setGlobal('PointerEvent', dom.window.PointerEvent ?? dom.window.MouseEvent)
  setGlobal('KeyboardEvent', dom.window.KeyboardEvent)
  setGlobal('ResizeObserver', dom.window.ResizeObserver)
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

const makeTranslator = dict => (key, params) => {
  const tpl = dict[key] ?? key
  if (!params) return tpl
  return String(tpl).replace(/\{(\w+)\}/g, (_m, k) => String(params[k] ?? ''))
}

test('W5-1: foldSearchText preserves Indic/Thai vowels while folding nasal signs, accents, Greek sigma, and Turkish İ', () => {
  // Distinct semantic vowels must NOT collide
  assert.equal(matchesBotSearch('माल Bot', 'मेल'), false)
  assert.equal(matchesBotSearch('मेल Bot', 'मेल'), true)
  assert.equal(matchesBotSearch('กี Bot', 'กิ'), false)
  assert.equal(matchesBotSearch('กิ Bot', 'กิ'), true)
  // Devanagari nasal variants collapse cleanly
  assert.equal(matchesBotSearch('माँ Bot', 'मां'), true)
  // Turkish dotted I, Latin accents, Greek final sigma, and unspaced CJK/Latin
  assert.equal(foldSearchText('İstanbul'), 'istanbul')
  assert.equal(foldSearchText('i\u0307stanbul'), 'istanbul')
  assert.equal(matchesBotSearch('İstanbul Ops', 'istanbul'), true)
  assert.equal(matchesBotSearch('Café Writer', 'cafe'), true)
  assert.equal(matchesBotSearch('Όδυσσεύς', 'οδυσσευσ'), true)
  assert.equal(matchesBotSearch('代码Review 助手', '代码 review'), true)
})

test('W5-2: formatGroupSubtitle cleans Markdown tables/fences/comments and falls back to members on [PASS]', () => {
  const t = makeTranslator({
    sidebarPendingCount: '{count} 项待处理',
    sidebarRunningTasks: '{count} 项运行中',
    running: '运行中',
    groupSubtitleSep: '、',
  })
  const room = { id: 'r1', members: ['a', 'b'] }
  const botsById = new Map([['a', { id: 'a', name: 'Alice' }], ['b', { id: 'b', name: 'Bob' }]])
  assert.deepEqual(
    formatGroupSubtitle({
      room,
      roomRow: { lastRow: { text: '| 项 | 状态 |\n| --- | --- |\n| API | 通过 |' } },
      botsById,
      t,
    }),
    { subtitle: '项 状态 API 通过', urgent: false },
  )
  assert.deepEqual(
    formatGroupSubtitle({
      room,
      roomRow: { lastRow: { text: '```js\nship()\n```' } },
      botsById,
      t,
    }),
    { subtitle: 'ship()', urgent: false },
  )
  assert.deepEqual(
    formatGroupSubtitle({
      room,
      roomRow: { lastRow: { text: '<!-- hidden -->\n[PASS]' } },
      botsById,
      t,
    }),
    { subtitle: 'Alice、Bob', urgent: false },
  )
})

test('W5-5 & W5-6: TaskActionDock uses turnStartedAt and WorkerLiveMeta exposes full model title on hover', async (t) => {
  const { dom, React, root, mod } = mountWave5(t)
  const tr = makeTranslator(mod.zh)
  const now = Date.now()
  const turnStart = now - 2 * 60_000
  const oldStart = now - 2 * 60 * 60_000

  const snapshot = {
    phase: 'ready',
    bots: [{ id: 'b1', name: 'Alpha', sessionId: 's-b1', tasks: [] }],
    tasks: [{
      id: 't1',
      botId: 'b1',
      sessionId: 's-t1',
      title: 'Long audit',
      status: 'running',
      origin: 'task',
      model: 'anthropic/claude-sonnet-4-5-thinking',
      effort: 'high',
      startedAt: oldStart,
      turnStartedAt: turnStart,
    }],
    works: [],
    pausedWorks: [],
    approvals: [],
    readOnly: false,
  }
  const useBots = sel => sel(snapshot)
  const useSessionStatus = sel => sel(new Map())

  await React.act(async () => {
    root.render(React.createElement(mod.TaskActionDock, {
      t: tr,
      sessionId: 's-b1',
      useBots,
      useSessionStatus,
      botsClient: { stopTask: async () => {}, sendTask: async () => {} },
    }))
  })
  const pill = dom.window.document.querySelector('.omx-worker-dock-pill')
  assert.ok(pill)
  await React.act(async () => { pill.click() })

  const age = dom.window.document.querySelector('.omx-worker-age')
  assert.equal(age?.textContent, '2m')

  const modelBadge = dom.window.document.querySelector('.omx-worker-model-badge')
  assert.equal(modelBadge?.getAttribute('title'), 'anthropic/claude-sonnet-4-5-thinking high')
})

test('W5-6: BotTree shows trailing numeric urgent badges on Bot, Group, and Section headers (open and collapsed)', async (t) => {
  const { dom, React, root, mod } = mountWave5(t)
  const tr = makeTranslator(mod.zh)
  const baseSnapshot = {
    phase: 'ready',
    bots: [
      { id: 'b1', name: 'Lead', sessionId: 's-b1', sectionId: 'sec-1', tasks: [] },
      { id: 'b2', name: 'Dev', sessionId: 's-b2', sectionId: 'sec-1', tasks: [] },
    ],
    mainBotIds: ['b1'],
    sections: [{ id: 'sec-1', name: 'Core Team', order: 0, collapsed: false }],
    rooms: [{ id: 'r1', name: 'Ship Room', sectionId: 'sec-1', members: ['b1', 'b2'] }],
    roomRows: [],
    approvals: [
      { id: 'a1', botId: 'b1', sessionId: 's-b1', toolName: 'bash', reason: 'check' },
      { id: 'a2', botId: 'b2', roomId: 'r1', sessionId: 's-b2', toolName: 'bash', reason: 'deploy' },
    ],
    pausedWorks: [
      { id: 'p1', from: 'b1', to: 'b2', reason: 'paused' },
    ],
    waiting: {},
    botActivity: {},
  }
  const renderTree = snap => React.act(async () => {
    root.render(React.createElement(mod.BotTree, {
      t: tr,
      wide: true,
      useBots: sel => sel(snap),
      useSessions: sel => sel({ ids: [], byId: {} }),
      useWorkspaces: sel => sel({ items: [] }),
      useSessionStatus: sel => sel(new Map()),
      run: async () => ({}),
      refresh: () => {},
      openSession: () => {},
      openRoom: () => {},
    }))
  })

  await renderTree(baseSnapshot)
  const secBadgeOpen = dom.window.document.querySelector('[data-section-urgent="sec-1"]')
  assert.equal(secBadgeOpen?.textContent?.trim(), '3') // a1 + a2 + p1 deduped
  const botBadge = dom.window.document.querySelector('[data-row-kind="bot"][data-bot-id="b1"] .omx-bot-urgent-badge')
  assert.equal(botBadge?.textContent?.trim(), '2') // a1 + p1
  const groupBadge = dom.window.document.querySelector('[data-row-kind="group"][data-room-id="r1"] .omx-bot-urgent-badge')
  assert.equal(groupBadge?.textContent?.trim(), '1') // a2

  // Collapsed section still shows the exact same numeric badge.
  await renderTree({
    ...baseSnapshot,
    sections: [{ id: 'sec-1', name: 'Core Team', order: 0, collapsed: true }],
  })
  const secBadgeCollapsed = dom.window.document.querySelector('[data-section-urgent="sec-1"]')
  assert.equal(secBadgeCollapsed?.textContent?.trim(), '3')

  // Shared pausedWork reflected in botActivity for both bots must NOT double-count.
  await renderTree({
    ...baseSnapshot,
    approvals: [],
    pausedWorks: [{ id: 'p1', from: 'b1', to: 'b2', reason: 'paused' }],
    botActivity: {
      b1: { pendingApprovalCount: 1, runningTaskCount: 0 },
      b2: { pendingApprovalCount: 1, runningTaskCount: 0 },
    },
  })
  const sharedSecBadge = dom.window.document.querySelector('[data-section-urgent="sec-1"]')
  assert.equal(sharedSecBadge?.textContent?.trim(), '1')
})

test('W5-6: AttentionInbox persists chosen filter across unmount/remount and styles.css satisfies hover and scroll bounds', async (t) => {
  const { dom, React, root, mod } = mountWave5(t)
  mod.resetAttentionInboxFilterForTest()
  const tr = makeTranslator(mod.zh)
  const items = [
    { key: 'k1', id: 'a1', kind: 'approval', botId: 'b1', toolName: 'bash', raw: { reason: 'Run check' } },
    { key: 'k2', id: 'p1', kind: 'paused', fromBotId: 'b1', toBotId: 'b2', pauseReason: 'paused', goal: 'Review' },
  ]
  const botsById = new Map([['b1', { id: 'b1', name: 'Alpha' }], ['b2', { id: 'b2', name: 'Beta' }]])
  const mountInbox = () => React.act(async () => {
    root.render(React.createElement(mod.AttentionInbox, {
      open: true,
      onClose: () => {},
      triggerRef: { current: null },
      items,
      botsById,
      t: tr,
    }))
  })

  await mountInbox()
  const tabs = [...dom.window.document.querySelectorAll('.omx-attention-filters button, .omx-attention-filters [role="tab"]')]
  const verifyTab = tabs.find(el => el.textContent?.includes(tr('attentionFilterVerify')))
  assert.ok(verifyTab, 'verify filter tab must render')
  await React.act(async () => { verifyTab.click() })
  assert.equal(dom.window.document.querySelectorAll('[data-attention-kind="paused"]').length, 1)
  assert.equal(dom.window.document.querySelectorAll('[data-attention-kind="approval"]').length, 0)

  // Unmount (simulate workspace switch) and remount.
  await React.act(async () => { root.render(null) })
  await mountInbox()
  assert.equal(dom.window.document.querySelectorAll('[data-attention-kind="paused"]').length, 1)
  assert.equal(dom.window.document.querySelectorAll('[data-attention-kind="approval"]').length, 0)

  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  assert.match(css, /\.omx-bot-group:hover,\s*\.omx-bot-session:hover,\s*\.omx-bot-section-toggle:hover\s*\{[^}]*background:\s*var\(--dsw-alias-interactive-bg-hover\)/s)
  assert.match(css, /\.omx-bot-urgent-badge\s*\{[^}]*font-size:\s*12px/s)
  assert.match(css, /\.omx-approval-card\s+\.omx-task-desc\s*\{[^}]*max-height:\s*6\.5em;[^}]*overflow-y:\s*auto;/s)
  assert.match(css, /\.omx-worker-model-badge\s*>\s*\*\s*\{[^}]*text-overflow:\s*ellipsis;/s)
})
