import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInThisContext } from 'node:vm'
import * as esbuild from 'esbuild'
import { JSDOM } from 'jsdom'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { foldSearchText, matchesBotSearch, tokenizeSearchQuery } from './sidebar-search.js'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../..')
const require = createRequire(import.meta.url)

async function compileWave4Bundle() {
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
        export { TaskActionDock, TaskHeaderBar, formatWorkerModelLabel } from './TaskHeaderBar.jsx'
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

const BUNDLE_CODE = await compileWave4Bundle()

function mountWave4(t) {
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

test('W4-5: sidebar-search handles unspaced CJK/Latin queries and NFD/NFC accent folding', () => {
  assert.equal(foldSearchText('Cafe\u0301'), 'cafe')
  assert.deepEqual(tokenizeSearchQuery('代码 review'), ['代码', 'review'])
  assert.equal(matchesBotSearch('代码Review 助手', '代码 review'), true)
  assert.equal(matchesBotSearch('Cafe\u0301 Bot', 'café'), true)
  assert.equal(matchesBotSearch('Café Bot', 'cafe'), true)
  assert.equal(matchesBotSearch('系统助手 架构', '架构'), true)
  assert.equal(matchesBotSearch('系统助手 架构', '运维'), false)
})

test('W4-5: BotTree filters unspaced CJK/Latin, role, and NFD bot names cleanly', async (t) => {
  const { dom, React, root, mod } = mountWave4(t)
  const snapshot = {
    phase: 'ready',
    bots: [
      { id: 'b1', name: '代码Review', role: '评审', sessionId: 's-b1', tasks: [] },
      { id: 'b2', name: 'Cafe\u0301 Bot', role: '文案', sessionId: 's-b2', tasks: [] },
      { id: 'b3', name: '系统助手', role: '架构', sessionId: 's-b3', tasks: [] },
    ],
    mainBotIds: ['b1'],
    sections: [],
    rooms: [],
    roomRows: [],
    privateArchives: [],
    approvals: [],
    pausedWorks: [],
    waiting: {},
    botActivity: {},
  }
  const tFn = makeTranslator(mod.zh)
  await React.act(async () => {
    root.render(React.createElement(mod.BotTree, {
      t: tFn,
      wide: true,
      expandSidebar: () => {},
      useBots: sel => sel(snapshot),
      useSessions: sel => sel({ ids: [], byId: {} }),
      useWorkspaces: sel => sel({ items: [] }),
      useSessionStatus: sel => sel(new Map()),
      run: async () => ({}),
      refresh: async () => {},
      openSession: () => {},
      openRoom: () => {},
    }))
  })

  const searchToggle = dom.window.document.querySelector('[data-omx-search-toggle="true"]')
  assert.ok(searchToggle, 'Expected sidebar search toggle button')
  await React.act(async () => { searchToggle.click() })
  const input = dom.window.document.querySelector('input[type="search"], input[aria-label]')
  assert.ok(input, 'Expected sidebar search input')

  const typeQuery = async (val) => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
    await React.act(async () => {
      setter.call(input, val)
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
  }

  await typeQuery('代码 review')
  assert.deepEqual(
    [...dom.window.document.querySelectorAll('[data-row-kind="bot"]')].map(el => el.getAttribute('data-bot-id')).filter(Boolean),
    ['b1', 'b1'],
  )

  await typeQuery('café')
  assert.equal(dom.window.document.querySelectorAll('button[data-bot-id="b2"]').length, 1)
  assert.equal(dom.window.document.querySelectorAll('button[data-bot-id="b1"]').length, 0)

  await typeQuery('架构')
  assert.equal(dom.window.document.querySelectorAll('button[data-bot-id="b3"]').length, 1)
})

test('W4-5: TaskActionDock Worker Dock renders model/effort badge and live tool activity', async (t) => {
  const { dom, React, root, mod } = mountWave4(t)
  assert.equal(mod.formatWorkerModelLabel('deepseek/deepseek-reasoner', 'high'), 'deepseek-reasoner high')
  assert.equal(mod.formatWorkerModelLabel('local-claude/opus', 'low'), 'local-claude/opus low')
  assert.equal(mod.formatWorkerModelLabel('', 'high'), '')

  const snapshot = {
    phase: 'ready',
    readOnly: true,
    bots: [
      { id: 'b1', name: 'Lead', sessionId: 's-lead', tasks: [] },
      { id: 'b2', name: 'Architect', sessionId: 's-arch', tasks: [] },
    ],
    tasks: [
      {
        id: 't1',
        botId: 'b1',
        sessionId: 's-t1',
        title: 'Audit ledger',
        status: 'running',
        origin: 'task',
        model: 'deepseek/deepseek-reasoner',
        effort: 'high',
        liveTool: { name: 'read_file', since: Date.now() },
      },
      {
        id: 't2',
        botId: 'b1',
        sessionId: 's-t2',
        title: 'Plain task',
        status: 'running',
        origin: 'task',
      },
    ],
    works: [
      {
        workId: 'w1',
        ref: 'W18',
        fromBotId: 'b1',
        toBotId: 'b2',
        sessionId: 's-w1',
        status: 'running',
        model: 'anthropic/claude-sonnet-4',
        effort: 'medium',
        liveTool: { name: 'run_command', since: Date.now() },
      },
    ],
    approvals: [],
    pausedWorks: [],
  }

  await React.act(async () => {
    root.render(React.createElement(mod.TaskActionDock, {
      t: makeTranslator(mod.zh),
      sessionId: 's-lead',
      useBots: sel => sel(snapshot),
      botsClient: { stopTask: async () => {}, cancelWork: async () => {} },
      openSession: () => {},
    }))
  })

  const pill = dom.window.document.querySelector('.omx-worker-dock-pill')
  assert.ok(pill, 'Expected worker dock pill')
  await React.act(async () => {
    pill.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })

  const pop = dom.window.document.querySelector('.omx-worker-dock-popover')
  assert.ok(pop, 'Expected worker dock popover')
  assert.equal(pop.textContent.includes('deepseek-reasoner high'), true)
  assert.equal(pop.textContent.includes('正在调用 read_file'), true)
  assert.equal(pop.textContent.includes('claude-sonnet-4 medium'), true)
  assert.equal(pop.textContent.includes('正在调用 run_command'), true)
  assert.equal(pop.querySelectorAll('.omx-worker-live-meta').length, 2, 'Plain task without model/liveTool should omit metadata row')
  assert.equal(pop.textContent.includes('\u00b7'), false, 'Worker dock must not contain middot separators')

  // Verify readOnly disables mutating buttons inside popover
  const stopBtn = [...pop.querySelectorAll('button')].find(b => b.textContent.includes('停止任务'))
  const cancelBtn = [...pop.querySelectorAll('button')].find(b => b.textContent.includes('取消工单'))
  assert.equal(stopBtn?.disabled, true)
  assert.equal(cancelBtn?.disabled, true)
})

test('W4-5: TaskHeaderBar popover also renders model/effort badge and live tool on active tasks', async (t) => {
  const { dom, React, root, mod } = mountWave4(t)
  const snapshot = {
    phase: 'ready',
    readOnly: true,
    bots: [{ id: 'b1', name: 'Lead', sessionId: 's-lead', tasks: [] }],
    tasks: [
      {
        id: 't-head',
        botId: 'b1',
        sessionId: 's-t-head',
        title: 'Header task',
        status: 'running',
        origin: 'task',
        model: 'deepseek/deepseek-reasoner',
        effort: 'high',
        liveTool: { name: 'edit_file', since: Date.now() },
      },
    ],
    works: [],
    approvals: [],
    pausedWorks: [],
  }
  await React.act(async () => {
    root.render(React.createElement(mod.TaskHeaderBar, {
      t: makeTranslator(mod.zh),
      sessionId: 's-lead',
      useBots: sel => sel(snapshot),
      botsClient: { stopTask: async () => {} },
      openSession: () => {},
    }))
  })
  const pill = dom.window.document.querySelector('.omx-task-pill')
  assert.ok(pill, 'Expected TaskHeaderBar pill')
  await React.act(async () => {
    pill.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
  const pop = dom.window.document.querySelector('.omx-task-popover')
  assert.ok(pop, 'Expected TaskHeaderBar popover')
  assert.equal(pop.querySelectorAll('.omx-worker-live-meta').length, 1)
  assert.equal(pop.textContent.includes('deepseek-reasoner high'), true)
  assert.equal(pop.textContent.includes('正在调用 edit_file'), true)
})
