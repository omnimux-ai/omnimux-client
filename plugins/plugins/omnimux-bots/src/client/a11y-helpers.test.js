import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInThisContext } from 'node:vm'
import * as esbuild from 'esbuild'
import fc from 'fast-check'
import { JSDOM } from 'jsdom'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { containsNode, trapDialogFocus } from './a11y-helpers.js'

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
  return result.outputFiles.at(0).text
}

const BUNDLE_CODE = await compileSidebarBundle()

test('containsNode prevents TypeError on non-Node targets while matching DOM containment', () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"><div id="outer"><span id="inner">hi</span></div><div id="sibling"></div></div></body></html>')
  const { document, window } = dom.window
  const outer = document.getElementById('outer')
  const inner = document.getElementById('inner')
  const textNode = inner.firstChild
  const sibling = document.getElementById('sibling')
  const detached = document.createElement('div')

  assert.throws(() => outer.contains(window), TypeError)
  assert.equal(containsNode(outer, window), false)
  assert.equal(containsNode(outer, new window.EventTarget()), false)
  assert.equal(containsNode(outer, {}), false)
  assert.equal(containsNode(outer, null), false)
  assert.equal(containsNode(outer, undefined), false)
  assert.equal(containsNode(outer, 'outer'), false)
  assert.equal(containsNode(outer, 42), false)
  assert.equal(containsNode(null, inner), false)
  assert.equal(containsNode(outer, detached), false)
  assert.equal(containsNode(outer, sibling), false)
  assert.equal(containsNode(outer, outer), true)
  assert.equal(containsNode(outer, inner), true)
  assert.equal(containsNode(outer, textNode), true)

  // Cross-realm Document container and adopted child Node
  const foreignDom = new JSDOM('<!doctype html><html><body><span id="foreign">x</span></body></html>')
  const foreignNode = foreignDom.window.document.getElementById('foreign')
  assert.equal(containsNode(foreignDom.window.document, foreignDom.window.document.body), true)
  assert.equal(containsNode(foreignDom.window.document, foreignDom.window), false)
  const adopted = document.adoptNode(foreignNode)
  outer.appendChild(adopted)
  assert.equal(containsNode(outer, adopted), true)
  foreignDom.window.close()
})

test('containsNode property: never throws across arbitrary non-Node inputs and nested DOM depths', () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="stage"></div></body></html>')
  const { document, window } = dom.window
  const stage = document.getElementById('stage')

  const nonNodeArb = fc.oneof(
    fc.constant(null),
    fc.constant(undefined),
    fc.constant(window),
    fc.constant({ nodeType: 1 }),
    fc.boolean(),
    fc.integer(),
    fc.string(),
    fc.object(),
  )

  fc.assert(
    fc.property(fc.integer({ min: 1, max: 5 }), nonNodeArb, (depth, candidate) => {
      stage.innerHTML = ''
      let cursor = stage
      let deepest = stage
      for (let i = 0; i < depth; i += 1) {
        const next = document.createElement('div')
        cursor.appendChild(next)
        cursor = next
        deepest = next
      }
      assert.equal(containsNode(stage, candidate), false)
      assert.equal(containsNode(stage, deepest), true)
      assert.equal(containsNode(deepest, stage), false)
    }),
    { numRuns: 40, seed: 20261230 },
  )
})

test('trapDialogFocus safely handles non-Node activeElement without throwing', () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="dialog"><button id="b1">A</button><button id="b2">B</button></div></body></html>')
  const { document, window } = dom.window
  const dialog = document.getElementById('dialog')
  const b1 = document.getElementById('b1')
  let focusedId = null
  b1.focus = () => { focusedId = b1.id }
  const prevDesc = Object.getOwnPropertyDescriptor(document, 'activeElement')
  Object.defineProperty(document, 'activeElement', {
    value: window,
    configurable: true,
  })
  const prevDoc = globalThis.document
  globalThis.document = document
  try {
    let prevented = false
    const handled = trapDialogFocus(dialog, {
      key: 'Tab',
      shiftKey: false,
      preventDefault() { prevented = true },
    })
    assert.equal(handled, true)
    assert.equal(prevented, true)
    assert.equal(focusedId, b1.id)
  } finally {
    if (prevDesc) Object.defineProperty(document, 'activeElement', prevDesc)
    else delete document.activeElement
    globalThis.document = prevDoc
  }
})

test('BotTree pointerleave and dragleave handlers ignore non-Node relatedTarget without throwing', async (t) => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  })
  const prevGlobals = new Map()
  const setGlobal = (key, val) => {
    prevGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true })
  }
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MouseEvent', 'PointerEvent', 'DragEvent', 'localStorage', 'navigator', 'getComputedStyle', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    if (key in dom.window) setGlobal(key, dom.window[key])
  }
  if (!dom.window.PointerEvent) setGlobal('PointerEvent', dom.window.MouseEvent)
  if (!dom.window.DragEvent) setGlobal('DragEvent', dom.window.Event)
  setGlobal('IS_REACT_ACT_ENVIRONMENT', true)

  const React = require('react')
  const { act } = React
  const { createRoot } = require('react-dom/client')
  const mod = { exports: {} }
  const fn = runInThisContext(`(function(require, module, exports){${BUNDLE_CODE}\n})`)
  fn(require, mod, mod.exports)
  const { BotTree, zh } = mod.exports
  const translate = (key, params) => {
    const tpl = zh[key] ?? key
    return params ? String(tpl).replace(/\{(\w+)\}/g, (_m, k) => String(params[k] ?? '')) : tpl
  }

  const snapshot = {
    phase: 'ready',
    bots: [{ id: 'bot-1', name: 'Helper', role: 'Assistant', color: 'green', sessionId: 's-1', tasks: [] }],
    mainBotIds: ['bot-1'],
    sections: [],
    rooms: [],
    roomRows: [],
    approvals: [],
    pausedWorks: [],
    waiting: {},
    botActivity: {},
  }
  const container = dom.window.document.getElementById('root')
  const root = createRoot(container)
  const errors = []
  const onError = (ev) => errors.push(ev.error ?? ev.message)
  dom.window.addEventListener('error', onError)

  t.after(async () => {
    dom.window.removeEventListener('error', onError)
    await act(async () => { root.unmount() })
    dom.window.close()
    for (const [key, desc] of prevGlobals.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else delete globalThis[key]
    }
  })

  await act(async () => {
    root.render(React.createElement(BotTree, {
      t: translate,
      wide: true,
      expandSidebar() {},
      useBots: fn => fn(snapshot),
      useSessions: fn => fn({ ids: ['s-1'], byId: { 's-1': { retainedBy: { mainView: 1 } } } }),
      useWorkspaces: fn => fn({ items: [] }),
      useSessionStatus: fn => fn(new Map()),
      run: async () => ({}),
      refresh() {},
      openSession() {},
      openRoom() {},
      createGroup: async () => ({}),
    }))
  })

  const rowItem = container.querySelector('div[data-row-kind="bot"]')
  assert.equal(Boolean(rowItem), true, 'expected rendered BotRow wrapper')
  const row = container.querySelector('div[data-row-kind="bot"] > .omx-bot-line')
  assert.equal(Boolean(row), true, 'expected rendered BotRow line')
  const header = container.querySelector('.omx-bots-header-line')
  assert.equal(Boolean(header), true, 'expected rendered header line')

  const PointerCtor = dom.window.PointerEvent ?? dom.window.MouseEvent
  await act(async () => {
    row.dispatchEvent(new PointerCtor('pointerover', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 420))
  })
  assert.equal(Boolean(dom.window.document.body.querySelector('.omx-bot-hover-popover')), true, 'hover card should open before pointerout')

  await act(async () => {
    const leaveEvent = new PointerCtor('pointerout', { bubbles: true })
    Object.defineProperty(leaveEvent, 'relatedTarget', { value: dom.window })
    row.dispatchEvent(leaveEvent)

    const dragLeaveRow = new dom.window.Event('dragleave', { bubbles: true })
    Object.defineProperty(dragLeaveRow, 'relatedTarget', { value: dom.window })
    rowItem.dispatchEvent(dragLeaveRow)

    const dragLeaveHeader = new dom.window.Event('dragleave', { bubbles: true })
    Object.defineProperty(dragLeaveHeader, 'relatedTarget', { value: dom.window })
    header.dispatchEvent(dragLeaveHeader)
  })

  assert.equal(errors.length, 0, `unexpected window errors: ${errors.map(String).join('; ')}`)
})
