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
import {
  WORKER_DOCK_CLOSE_DELAY,
  WORKER_DOCK_OPEN_DELAY,
  compareWorkerDockItems,
  computeCenteredDockPopoverPosition,
  computeScrollFadeState,
  nextWorkerDockListIndex,
  workerDockItemGlyph,
  workerDockPillGlyph,
} from './worker-dock-helpers.js'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../..')
const require = createRequire(import.meta.url)

async function compileDockBundle() {
  const katexCssStub = {
    name: 'katex-css-stub',
    setup(b) {
      b.onResolve({ filter: /katex.*\.css$/ }, args => ({ path: args.path, namespace: 'katex-stub' }))
      b.onLoad({ filter: /.*/, namespace: 'katex-stub' }, () => ({ contents: '', loader: 'js' }))
    },
  }
  const result = await esbuild.build({
    absWorkingDir: here,
    stdin: {
      contents: `
        export { TaskActionDock } from './TaskHeaderBar.jsx'
        export { zh } from './locales.js'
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

const BUNDLE_CODE = await compileDockBundle()

const makeTranslator = dict => (key, params) => {
  const tpl = dict[key] ?? key
  if (!params) return tpl
  return String(tpl).replace(/\{(\w+)\}/g, (_m, k) => String(params[k] ?? ''))
}

async function mountDock(t, { snapshot, botsClient, openSession = () => {}, sessionId = 's-lead' }) {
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
  setGlobal('Element', dom.window.Element)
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
  const rootEl = dom.window.document.getElementById('root')
  const root = createRoot(rootEl)

  t.after(async () => {
    await React.act(async () => { root.unmount() })
    dom.window.close()
    for (const [key, desc] of prevGlobals.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else delete globalThis[key]
    }
  })

  await React.act(async () => {
    root.render(React.createElement(module.exports.TaskActionDock, {
      t: makeTranslator(module.exports.zh),
      sessionId,
      useBots: sel => sel(snapshot),
      botsClient,
      openSession,
    }))
  })

  return { dom, React, rootEl }
}

test('worker-dock-helpers: glyph priority, urgency sorting, centered positioning, scroll fade, and keyboard targets', () => {
  assert.equal(workerDockItemGlyph({ status: 'waiting_approval' }), 'ask')
  assert.equal(workerDockItemGlyph({ status: 'running', askState: 'awaiting-answer' }), 'ask')
  assert.equal(workerDockItemGlyph({ status: 'failed' }), 'failed')
  assert.equal(workerDockItemGlyph({ status: 'running' }), 'running')
  assert.equal(workerDockItemGlyph({ status: 'queued' }), 'queued')
  assert.equal(workerDockItemGlyph({ status: 'waiting' }), 'queued')
  assert.equal(workerDockItemGlyph({ status: 'done' }), 'done')

  assert.equal(workerDockPillGlyph([{ status: 'running' }], [{ status: 'queued' }], []), 'running')
  assert.equal(workerDockPillGlyph([{ status: 'running' }], [{ status: 'queued' }], [{ id: 'a1' }]), 'ask')
  assert.equal(workerDockPillGlyph([], [{ status: 'queued' }], []), 'queued')

  const ordered = [
    { id: 'q1', status: 'queued', updatedAt: 900 },
    { id: 'r1', status: 'running', updatedAt: 100 },
    { id: 'r2', status: 'running', updatedAt: 500 },
    { id: 'a1', status: 'waiting_approval', updatedAt: 50 },
    { id: 'f1', status: 'failed', updatedAt: 10 },
  ].sort(compareWorkerDockItems)
  assert.deepEqual(ordered.map(x => x.id), ['a1', 'f1', 'r2', 'r1', 'q1'])

  const desktop = computeCenteredDockPopoverPosition(
    { left: 600, top: 700, width: 120, height: 28 },
    180,
    { width: 1440, height: 900 },
  )
  assert.equal(desktop.width, 480)
  assert.equal(desktop.left, 420)
  assert.equal(desktop.top, 512)

  const narrow = computeCenteredDockPopoverPosition(
    { left: 135, top: 700, width: 120, height: 28 },
    200,
    { width: 390, height: 844 },
  )
  assert.equal(narrow.width, 374)
  assert.equal(narrow.left, 8)

  assert.equal(computeScrollFadeState(0, 200, 200), 'none')
  assert.equal(computeScrollFadeState(0, 200, 400), 'bottom')
  assert.equal(computeScrollFadeState(100, 200, 400), 'both')
  assert.equal(computeScrollFadeState(200, 200, 400), 'top')

  assert.equal(nextWorkerDockListIndex('ArrowDown', 0, 3), 1)
  assert.equal(nextWorkerDockListIndex('ArrowUp', 0, 3), 'pill')
  assert.equal(nextWorkerDockListIndex('ArrowUp', 2, 3), 1)
  assert.equal(nextWorkerDockListIndex('Home', 2, 3), 0)
  assert.equal(nextWorkerDockListIndex('End', 0, 3), 2)
})

test('Orca WorkerDock: opaque popover, headerless delegation view, full-row click isolation, and hover/pin/Escape', async t => {
  const opened = []
  const cancelled = []
  const now = Date.now()
  const snapshot = {
    readOnly: false,
    bots: [
      { id: 'b1', name: '主助理', sessionId: 's-lead', tasks: [] },
      { id: 'b2', name: '磁力片动画', sessionId: 's-anim', tasks: [] },
    ],
    tasks: [],
    works: [
      { workId: 'w2', fromBotId: 'b1', toBotId: 'b1', status: 'waiting', startedAt: now - 180_000 },
      { workId: 'w1', ref: 'W1', fromBotId: 'b1', toBotId: 'b2', status: 'queued', sessionId: 's-w1', startedAt: now - 60_000 },
    ],
    pausedWorks: [],
    approvals: [],
  }
  const { dom, React, rootEl } = await mountDock(t, {
    snapshot,
    botsClient: {
      cancelWork: async id => { cancelled.push(id) },
    },
    openSession: sid => opened.push(sid),
  })

  const pill = rootEl.querySelector('.omx-worker-dock-pill')
  assert.ok(pill)
  assert.equal(pill.textContent.includes('后台工作栏'), false, 'Pill drops redundant static title')
  assert.equal(pill.textContent.includes('·'), false, 'Pill must not contain middots')
  assert.equal(pill.querySelector('.omx-worker-dock-dot')?.getAttribute('data-glyph'), 'queued')
  assert.equal(pill.querySelector('.omx-worker-dock-chevron')?.getAttribute('data-expanded'), 'false')

  // 150ms hover-open opens popover; leaving closes after 240ms (deterministic fake timers)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    await React.act(async () => {
      pill.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true }))
    })
    await React.act(async () => { t.mock.timers.tick(WORKER_DOCK_OPEN_DELAY - 1) })
    assert.equal(dom.window.document.body.querySelector('.omx-worker-dock-popover'), null, 'Popover stays closed before 150ms hover-open')
    await React.act(async () => { t.mock.timers.tick(1) })
    let pop = dom.window.document.body.querySelector('.omx-worker-dock-popover')
    assert.ok(pop, 'Expected popover to open after hover delay')
    assert.equal(pop.querySelector('.omx-task-popover-head'), null, 'Headerless popover omits title/close bar')
    assert.equal(pop.querySelector('.omx-worker-dock-group-label'), null, 'Single-category list omits group label')
    assert.equal(pop.querySelector('button[aria-label="关闭"]'), null, 'No redundant close button')
    assert.equal(pop.textContent.includes('打开会话'), false, 'No redundant standalone open button')

    // Leave hover zone -> still open at 239ms, closed at 240ms
    await React.act(async () => {
      pill.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true }))
    })
    await React.act(async () => { t.mock.timers.tick(WORKER_DOCK_CLOSE_DELAY - 1) })
    assert.ok(dom.window.document.body.querySelector('.omx-worker-dock-popover'), 'Popover stays open within 240ms grace')
    await React.act(async () => { t.mock.timers.tick(1) })
    assert.equal(dom.window.document.body.querySelector('.omx-worker-dock-popover'), null)

    // Reopen by hover then click pill -> upgrades to pinned (stays open on mouseleave)
    await React.act(async () => {
      pill.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true }))
    })
    await React.act(async () => { t.mock.timers.tick(WORKER_DOCK_OPEN_DELAY) })
    await React.act(async () => {
      pill.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, detail: 1 }))
    })
    await React.act(async () => {
      pill.dispatchEvent(new dom.window.MouseEvent('mouseout', { bubbles: true }))
    })
    await React.act(async () => { t.mock.timers.tick(WORKER_DOCK_CLOSE_DELAY + 80) })
    pop = dom.window.document.body.querySelector('.omx-worker-dock-popover')
    assert.ok(pop, 'Click during hover pins the popover open')

    // Action button click does not trigger full-row session navigation
    const cancelBtn = [...pop.querySelectorAll('button')].find(b => b.textContent.trim() === '取消工单')
    assert.ok(cancelBtn)
    await React.act(async () => { cancelBtn.click() })
    assert.deepEqual(cancelled, ['w1'])
    assert.deepEqual(opened, [])

    // Full-row click opens the delegated session
    const openBtn = pop.querySelector('[data-omx-worker-open="w1"]')
    assert.ok(openBtn)
    await React.act(async () => { openBtn.click() })
    assert.deepEqual(opened, ['s-w1'])
  } finally {
    t.mock.timers.reset()
  }
})

test('Orca WorkerDock: mixed list shows group label, sorts by urgency, navigates via keyboard, and uses two-step Escape for steer', async t => {
  const now = Date.now()
  const snapshot = {
    readOnly: false,
    bots: [
      { id: 'b1', name: '主助理', sessionId: 's-lead', tasks: [] },
      { id: 'b2', name: '渲染岗', sessionId: 's-ren', tasks: [] },
    ],
    tasks: [
      { id: 't-run', botId: 'b1', sessionId: 's-run', title: '常规任务', status: 'running', updatedAt: now - 10_000 },
      { id: 't-ask', botId: 'b1', sessionId: 's-ask', title: '待审批任务', status: 'waiting_approval', updatedAt: now - 120_000 },
    ],
    works: [
      { workId: 'w1', ref: 'W1', fromBotId: 'b1', toBotId: 'b2', status: 'queued', sessionId: 's-w1', updatedAt: now - 30_000 },
    ],
    pausedWorks: [],
    approvals: [],
  }
  const { dom, React, rootEl } = await mountDock(t, {
    snapshot,
    botsClient: {
      sendTask: async () => ({ ok: true }),
      stopTask: async () => ({ ok: true }),
      cancelWork: async () => ({ ok: true }),
    },
    openSession: () => {},
  })

  const pill = rootEl.querySelector('.omx-worker-dock-pill')
  assert.equal(pill.querySelector('.omx-worker-dock-dot')?.getAttribute('data-glyph'), 'ask')

  await React.act(async () => { pill.click() })
  const pop = dom.window.document.body.querySelector('.omx-worker-dock-popover')
  assert.ok(pop)
  assert.equal(pop.querySelector('.omx-worker-dock-group-label')?.textContent?.trim(), '协作委派')

  const rowIds = [...pop.querySelectorAll('[data-worker-row-id]')].map(el => el.getAttribute('data-worker-row-id'))
  assert.deepEqual(rowIds, ['t-ask', 't-run', 'w1'], 'Urgent waiting_approval task must sort ahead of newer running task')

  // Keyboard navigation across rows and back to pill
  const firstOpen = pop.querySelector('[data-omx-worker-open="t-ask"]')
  const secondOpen = pop.querySelector('[data-omx-worker-open="t-run"]')
  const thirdOpen = pop.querySelector('[data-omx-worker-open="w1"]')
  await React.act(async () => {
    pill.focus()
    pill.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  })
  assert.equal(dom.window.document.activeElement, firstOpen)
  await React.act(async () => {
    firstOpen.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  })
  assert.equal(dom.window.document.activeElement, secondOpen)
  await React.act(async () => {
    secondOpen.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }))
  })
  assert.equal(dom.window.document.activeElement, thirdOpen)
  await React.act(async () => {
    thirdOpen.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
  })
  assert.equal(dom.window.document.activeElement, firstOpen)
  await React.act(async () => {
    firstOpen.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
  })
  assert.equal(dom.window.document.activeElement, pill)

  // Two-step Escape when follow-up steer editor is open and focused
  const steerBtn = pop.querySelector('[data-worker-row-id="t-ask"] .omx-worker-action-btn')
  assert.ok(steerBtn)
  await React.act(async () => { steerBtn.click() })
  const input = pop.querySelector('.omx-worker-row-followup input')
  assert.ok(input)
  assert.equal(dom.window.document.activeElement, input)
  await React.act(async () => {
    input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  assert.ok(dom.window.document.body.querySelector('.omx-worker-dock-popover'), 'First Escape collapses steer editor without closing popover')
  assert.equal(pop.querySelector('.omx-worker-row-followup'), null)
  assert.equal(dom.window.document.activeElement, steerBtn)

  await React.act(async () => {
    dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  assert.equal(dom.window.document.body.querySelector('.omx-worker-dock-popover'), null, 'Second Escape closes popover')
  assert.equal(dom.window.document.activeElement, pill)
})

test('Orca WorkerDock: CSS enforces opaque surface, hover bridge, and scroll fade rules', () => {
  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  assert.match(
    css,
    /\.omx-worker-dock-popover\s*\{[^}]*background:\s*var\(--dsw-alias-bg-layer-2,\s*var\(--dsw-alias-bg-base\)\)/s,
  )
  assert.match(css, /\.omx-worker-dock-popover\s*\{[^}]*overflow:\s*visible;/s)
  assert.match(css, /\.omx-worker-dock-popover::after\s*\{[^}]*height:\s*8px;[^}]*pointer-events:\s*none;/s)
  assert.match(css, /\.omx-worker-dock-popover\[data-opener='hover'\]::after\s*\{[^}]*pointer-events:\s*auto;/s)
  assert.match(css, /\.omx-worker-dock-popover \.omx-worker-row-main\s*\{[^}]*flex:\s*1 1 0%;[^}]*width:\s*auto;/s)
  assert.match(css, /\.omx-worker-dock-list\[data-scroll-fade='bottom'\]/s)
  assert.match(css, /\.omx-worker-dock-popover \.omx-worker-row-open:hover:not\(:disabled\)[^{]*\{[^}]*background:\s*transparent;/s)
  assert.match(css, /\.omx-worker-dock-popover \.omx-worker-row-open:focus-visible\s*\{[^}]*outline-offset:\s*-2px;/s)
  assert.match(css, /\.omx-worker-row-detail\s*\{[^}]*white-space:\s*normal;/s)
  assert.match(css, /\.omx-worker-row\[data-has-actions='true'\]:is\(:hover, :focus-within, \[data-actions-visible='true'\]\) \.omx-worker-row-actions\s*\{[^}]*position:\s*relative;/s)
})
