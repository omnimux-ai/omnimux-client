/**
 * End-to-end JSDOM and style-probe verification for Quick Prompts:
 * - Slot registrations in `src/client/index.js` (`conversation.input.dock` & `conversation.input.right`)
 * - Real host stack (`createLibraryStore` + `createQuickPromptsStore` + `createAssetsDispatcher`)
 * - Floating pinned chips, `inputActions.captureInsertion()`/`insertText()`, `Alt+P`, `1~9`, `ArrowDown`, `Enter`, `Escape`
 * - Category tabs, 4-tier search ranking, inline create/edit/pin/reorder/3s double-click delete, collapse toggle
 * - Export & Import JSON (`merge` & `replace`) and live refresh via `omnimux:assets:changed`
 * - Opaque L2 popover surface, zero `backdrop-filter`, and scoped `.omx-qp-popover [hidden]` rule
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { createArtifactStore } from '../artifacts.js'
import { createAssetsDispatcher } from '../http-routes.js'
import { createLibraryStore } from '../library.js'
import { createMappingStore } from '../mappings.js'
import { createQuickPromptsStore } from '../quick-prompts/store.js'
import { QUICK_PROMPTS_CSS } from './quick-prompts/styles.js'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRoot = join(here, '..', '..')
const composerGeometryPath = join(pluginRoot, '..', '..', 'packages', 'client-shared', 'src', 'composer-geometry.js')
const pluginRequire = createRequire(join(pluginRoot, 'package.json'))
const { JSDOM } = pluginRequire('jsdom')

function createTempPaths(root) {
  const dir = join(root, 'omnimux', 'assets')
  return {
    trustedRoot: root,
    dir,
    mappingsFile: join(dir, 'mappings.json'),
    libraryFile: join(dir, 'library.json'),
    quickPromptsFile: join(dir, 'quick-prompts.json'),
    artifactsFile: join(dir, 'artifacts.json'),
    scansDir: join(dir, 'scans'),
    artifactsDir: join(dir, 'artifacts'),
    filesDir: join(dir, 'data', 'files'),
    textVersionsDir: join(dir, 'data', 'text-versions'),
  }
}

function installDomGlobals(dom) {
  const { window } = dom
  globalThis.window = window
  globalThis.document = window.document
  Object.defineProperty(globalThis, 'navigator', {
    value: window.navigator,
    configurable: true,
    writable: true,
  })
  globalThis.HTMLElement = window.HTMLElement
  globalThis.Node = window.Node
  globalThis.Event = window.Event
  globalThis.InputEvent = window.InputEvent
  globalThis.MouseEvent = window.MouseEvent
  globalThis.FocusEvent = window.FocusEvent
  globalThis.KeyboardEvent = window.KeyboardEvent
  globalThis.CustomEvent = window.CustomEvent
  globalThis.Blob = window.Blob
  globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  return window
}

async function bundleEntry(source, stubs = {}) {
  const res = await build({
    absWorkingDir: pluginRoot,
    stdin: {
      contents: source,
      resolveDir: here,
      loader: 'jsx',
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    write: false,
    external: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom', 'react-dom/client'],
    plugins: [
      {
        name: 'qa-stubs',
        setup(b) {
          b.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: 'dsh-ui-kit', namespace: 'stub' }))
          b.onResolve({ filter: /^dsh-ui-kit\/native-file-picker$/ }, () => ({ path: 'native-file-picker', namespace: 'stub' }))
          b.onResolve({ filter: /^@omnimux\/client-shared\/composer-geometry$/ }, () => ({
            path: composerGeometryPath,
          }))
          b.onResolve({ filter: /^@omnimux\/client-shared\// }, (args) => ({ path: args.path, namespace: 'stub' }))
          b.onResolve({ filter: /^omnimux-products\/locales$/ }, () => ({ path: 'products-locales', namespace: 'stub' }))
          b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'dsh-ui-kit') {
              return {
                loader: 'js',
                contents: `
                  const React = require('react')
                  const ReactDOM = require('react-dom')
                  const Button = React.forwardRef(({ variant, size, leadingIcon, trailingIcon, loading, children, disabled, type = 'button', ...rest }, ref) =>
                    React.createElement('button', { ref, type, disabled: Boolean(disabled || loading), 'aria-busy': loading ? 'true' : undefined, ...rest }, leadingIcon, children, trailingIcon))
                  const IconButton = React.forwardRef(({ variant, size, loading, children, disabled, type = 'button', ...rest }, ref) =>
                    React.createElement('button', { ref, type, disabled: Boolean(disabled || loading), 'aria-busy': loading ? 'true' : undefined, ...rest }, children))
                  const createPortalSafe = (node, target) => ReactDOM.createPortal(node, target)
                  module.exports = { Button, IconButton, createPortalSafe }
                `,
              }
            }
            if (args.path === 'native-file-picker') {
              return { loader: 'js', contents: 'module.exports = { requestFilePicker: async () => null }' }
            }
            if (args.path === '@omnimux/client-shared/native-workbench-tab') {
              return { loader: 'js', contents: 'module.exports = { registerNativeWorkbenchTab: () => () => {} }' }
            }
            if (args.path === '@omnimux/client-shared/asset-hub-store') {
              return { loader: 'js', contents: 'module.exports = { ASSET_HUB_TAB_ID: "omnimux-assets:hub" }' }
            }
            if (args.path === 'products-locales') {
              return { loader: 'js', contents: 'module.exports = { NS: "omnimux-products", en: {}, zh: {} }' }
            }
            return { loader: 'js', contents: stubs[args.path] || 'module.exports = {}' }
          })
        },
      },
    ],
  })
  const mod = { exports: {} }
  const fn = new Function('require', 'module', 'exports', res.outputFiles[0].text)
  fn(pluginRequire, mod, mod.exports)
  return mod.exports
}

function setInputValue(el, value) {
  const proto = el.tagName === 'TEXTAREA'
    ? el.ownerDocument.defaultView.HTMLTextAreaElement.prototype
    : el.ownerDocument.defaultView.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter.call(el, value)
  el.dispatchEvent(new el.ownerDocument.defaultView.Event('input', { bubbles: true }))
  el.dispatchEvent(new el.ownerDocument.defaultView.Event('change', { bubbles: true }))
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

async function waitForActCondition(act, check, { timeoutMs = 3000, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15))
    })
  }
  throw new Error(`Timed out waiting for ${label}`)
}

test('QUICK_PROMPTS_CSS style contract keeps L2 popover opaque, zero backdrop-filter, and scoped [hidden]', () => {
  assert.equal(/(^|\n)\s*\[hidden\]\s*\{/.test(QUICK_PROMPTS_CSS), false)
  assert.match(QUICK_PROMPTS_CSS, /\.omx-qp-popover\s+\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/)
  assert.equal(/backdrop-filter\s*:/.test(QUICK_PROMPTS_CSS), false)

  const probe = runStyleDomProbe({
    name: 'quick-prompts-popover-surface',
    styles: `
      :root {
        --dsw-alias-bg-base: #151517;
        --dsw-alias-bg-layer-2: #2c2c2e;
        --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
        --dsw-alias-label-primary: #f9fafb;
        --dsw-elevation-panel: 0 16px 40px rgba(0, 0, 0, 0.5);
      }
      ${QUICK_PROMPTS_CSS}
    `,
    html: `
      <div class="omx-qp-popover" data-omx-qp-popover="true">
        <input type="file" hidden />
      </div>
    `,
    measure: () => {
      const pop = document.querySelector('[data-omx-qp-popover="true"]')
      const fileInput = pop.querySelector('input[type="file"]')
      const cs = getComputedStyle(pop)
      return {
        bg: cs.backgroundColor,
        backdrop: cs.backdropFilter,
        fileDisplay: getComputedStyle(fileInput).display,
      }
    },
  })
  assert.equal(probe.bg, 'rgb(44, 44, 46)')
  assert.equal(probe.backdrop, 'none')
  assert.equal(probe.fileDisplay, 'none')

  const belowProbe = runStyleDomProbe({
    name: 'quick-prompts-popover-below',
    styles: QUICK_PROMPTS_CSS,
    html: '<div class="omx-qp-popover" data-omx-qp-popover="true" data-placement="bottom" style="--omnimux-qp-top: 338px; --omnimux-qp-bottom: 88px; height: 120px; animation: none;"></div>',
    measure: () => {
      const pop = document.querySelector('[data-omx-qp-popover="true"]')
      const cs = getComputedStyle(pop)
      const rect = pop.getBoundingClientRect()
      return { top: cs.top, rectTop: Math.round(rect.top), rectBottom: Math.round(rect.bottom), height: Math.round(rect.height) }
    },
  })
  assert.equal(belowProbe.top, '338px')
  assert.equal(belowProbe.rectTop, 338)
  assert.equal(belowProbe.height, 120)
  assert.equal(belowProbe.rectBottom, 458)
})

let registeredDockOrder = null

test('apply(ctx) registers Quick Prompts dock and toolbar slots with expected IDs and order', async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://127.0.0.1/' })
  installDomGlobals(dom)
  try {
    const clientMod = await bundleEntry(`export { apply } from './index.js'`)
    const registrations = []
    const injected = []
    const ctx = {
      locale: {
        register: () => () => {},
        bind: () => (key) => key,
      },
      slots: {
        inject(slotName, fn) {
          injected.push(slotName)
          return fn()
        },
        register(meta, component) {
          registrations.push({ meta, component })
          return () => {}
        },
      },
      effect(fn) {
        return fn()
      },
    }
    clientMod.apply(ctx)
    assert.deepEqual(injected, ['conversation.input.dock', 'conversation.input.right'])
    const dock = registrations.find((r) => r.meta.id === 'omnimux-quick-prompts-bar')
    const trigger = registrations.find((r) => r.meta.id === 'omnimux-quick-prompts-trigger')
    assert.equal(dock.meta.name, 'conversation.input.dock')
    assert.equal(dock.meta.order, -10)
    assert.ok(dock.meta.order < 0, 'quick prompts bar must precede todo (0) and all 5..20 dock bars')
    registeredDockOrder = dock.meta.order
    const peers = [
      { id: dock.meta.id, order: dock.meta.order ?? 0 },
      { id: 'task-panel', order: 0 },
      { id: 'worktree-ui.progress', order: 5 },
      { id: 'omnimux-failed-send-bar', order: 5 },
      { id: 'goal', order: 10 },
      { id: 'omnimux-bots-room-approval-dock', order: 15 },
      { id: 'queue', order: 20 },
    ].sort((a, b) => a.order - b.order)
    assert.equal(peers[0].id, 'omnimux-quick-prompts-bar')
    assert.equal(peers[1].id, 'task-panel')
    assert.equal(peers.at(-1).id, 'queue')
    assert.equal(typeof dock.component, 'function')
    assert.equal(trigger.meta.name, 'conversation.input.right')
    assert.equal(trigger.meta.order, 15)
    assert.equal(typeof trigger.component, 'function')
  } finally {
    dom.window.close()
  }
})

test('Quick Prompts end-to-end client flow against real store and dispatcher', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omx-qp-e2e-'))
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  })
  const win = installDomGlobals(dom)
  const paths = createTempPaths(root)
  const mappings = createMappingStore({ paths })
  const artifacts = createArtifactStore({ paths })
  const library = createLibraryStore({ paths })
  const quickPrompts = createQuickPromptsStore({ library, paths })
  const dispatcher = createAssetsDispatcher({ mappings, artifacts, library, quickPrompts, paths })

  const originalFetch = globalThis.fetch
  const originalCreateObjectURL = globalThis.URL.createObjectURL
  const originalRevokeObjectURL = globalThis.URL.revokeObjectURL
  const originalAnchorClick = win.HTMLAnchorElement.prototype.click

  const exportedBlobs = []
  const downloadedNames = []
  const revokedUrls = []
  const hubListeners = new Map()

  // Strict 2-arg contract matching `plugins/omnimux/src/client/events-client.js`
  win.__omnimuxHubEvents = {
    subscribe(type, cb) {
      if (typeof cb !== 'function') throw new TypeError('event subscriber must be a function')
      if (!hubListeners.has(type)) hubListeners.set(type, new Set())
      hubListeners.get(type).add(cb)
      return () => hubListeners.get(type)?.delete(cb)
    },
    emit(evt) {
      const listeners = hubListeners.get(evt?.type)
      if (!listeners) return
      for (const cb of listeners) cb(evt)
    },
  }

  globalThis.URL.createObjectURL = (blob) => {
    exportedBlobs.push(blob)
    return `blob:mock-${exportedBlobs.length}`
  }
  globalThis.URL.revokeObjectURL = (url) => {
    revokedUrls.push(url)
  }
  win.HTMLAnchorElement.prototype.click = function () {
    downloadedNames.push(this.download)
  }

  globalThis.fetch = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase()
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    const result = await dispatcher.dispatch({
      method,
      url: String(url),
      host: '127.0.0.1',
      origin: 'http://127.0.0.1',
      body,
    })
    const payload = Object.hasOwn(result, 'rawJson') ? result.rawJson : result.body
    const ok = result.status >= 200 && result.status < 300
    return {
      ok,
      status: result.status,
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    }
  }

  const React = pluginRequire('react')
  const { act } = React
  const { createRoot } = pluginRequire('react-dom/client')

  const mod = await bundleEntry(`
    export { QuickPromptsFloatRow } from './quick-prompts/QuickPromptsFloatRow.jsx'
    export { QuickPromptsTrigger } from './quick-prompts/QuickPromptsTrigger.jsx'
    export { resetGlobalQuickPromptsStore } from './quick-prompts/store.js'
    export { zh } from './locales.js'
  `)

  const t = (key) => (Object.prototype.hasOwnProperty.call(mod.zh, key) ? mod.zh[key] : key)
  const insertedCalls = []
  let editorEl = null
  const inputActions = {
    captureInsertion() {
      return { start: 0, end: 0 }
    },
    insertText(text, span) {
      insertedCalls.push({ text, span })
      if (editorEl) editorEl.value = text
      return true
    },
  }

  function App() {
    return React.createElement(
      'div',
      { 'data-composer-seat': 'true', 'data-phase': 'hero' },
      React.createElement(mod.QuickPromptsFloatRow, { sessionId: 's1', inputActions, t }),
      React.createElement(
        'div',
        { 'data-composer-card': 'true' },
        React.createElement('textarea', {
          ref: (node) => { editorEl = node },
          'aria-label': '消息输入框',
        }),
        React.createElement(mod.QuickPromptsTrigger, { sessionId: 's1', inputActions, t }),
      ),
    )
  }

  const container = win.document.getElementById('root')
  const rootHandle = createRoot(container)
  const getPop = () => win.document.querySelector('[data-omx-qp-popover="true"]')
  const getChips = () => [...win.document.querySelectorAll('[data-omx-qp-float-row="true"] .omx-qp-chip')].map((el) => el.textContent.trim())
  const getTitles = () => [...win.document.querySelectorAll('.omx-qp-row-title')].map((el) => el.textContent.trim())

  try {
    await act(async () => {
      rootHandle.render(React.createElement(App))
      await flushMicrotasks()
    })

    // 1. Default hidden float bar & unchecked toggle, then opt in to show seeded pinned chips & insert via inputActions
    await act(async () => {
      win.document.querySelector('[data-omx-qp-trigger="true"]').click()
    })
    await waitForActCondition(act, () => Boolean(getPop()?.querySelector('[data-omx-qp-float-toggle="true"]')) && getTitles().length === 4, { label: 'popover loaded for default toggle check' })
    assert.equal(win.document.querySelector('[data-omx-qp-float-row="true"]'), null)
    assert.equal(getPop().querySelector('[data-omx-qp-float-toggle="true"]').checked, false)
    await act(async () => {
      getPop().querySelector('[data-omx-qp-float-toggle="true"]').click()
    })
    await waitForActCondition(act, () => getChips().length === 4, { label: 'seeded chips after opt-in' })
    assert.equal(getPop().querySelector('[data-omx-qp-float-toggle="true"]').checked, true)
    assert.deepEqual(getChips(), ['先分析别改代码', '代码审查', '精简总结', '定位报错'])
    await act(async () => {
      win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await waitForActCondition(act, () => getPop() === null, { label: 'close popover after opt-in' })
    await act(async () => {
      win.document.querySelector('[data-omx-qp-float-row="true"] .omx-qp-chip').click()
      await flushMicrotasks()
    })
    assert.equal(insertedCalls.length, 1)
    assert.match(insertedCalls[0].text, /先分析根因/)

    // 2. Trigger icon contract + hidden trigger ignores Alt+P; visible trigger opens on Alt+P, filters, searches, ArrowDown+Enter, Esc
    const triggerBtn = win.document.querySelector('[data-omx-qp-trigger="true"]')
    const triggerSvg = triggerBtn.querySelector('svg')
    assert.equal(Boolean(triggerSvg), true)
    assert.equal(triggerSvg.getAttribute('viewBox'), '0 0 24 24')
    assert.equal(triggerSvg.getAttribute('width'), '16')
    assert.equal(triggerSvg.getAttribute('height'), '16')
    assert.equal(triggerSvg.getAttribute('fill'), 'none')
    assert.equal(triggerSvg.getAttribute('stroke'), 'currentColor')
    assert.equal(triggerSvg.getAttribute('stroke-width'), '1.5')
    assert.equal(triggerSvg.getAttribute('stroke-linecap'), 'round')
    assert.equal(triggerSvg.getAttribute('stroke-linejoin'), 'round')
    assert.equal(triggerSvg.getAttribute('aria-hidden'), 'true')
    assert.equal(triggerSvg.querySelectorAll('path').length, 4)
    assert.equal(triggerSvg.hasAttribute('id'), false)
    assert.equal(triggerSvg.hasAttribute('class'), false)
    assert.equal(triggerSvg.querySelector('[id], [class]'), null)
    triggerBtn.getClientRects = () => []
    await act(async () => {
      win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'p', code: 'KeyP', altKey: true, bubbles: true, cancelable: true }))
      await flushMicrotasks()
    })
    assert.equal(getPop(), null)

    triggerBtn.getClientRects = () => [{ width: 28, height: 28, top: 0, left: 0, right: 28, bottom: 28 }]
    await act(async () => {
      win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'p', code: 'KeyP', altKey: true, bubbles: true, cancelable: true }))
      await flushMicrotasks()
    })
    assert.equal(Boolean(getPop()), true)
    assert.deepEqual([...getPop().querySelectorAll('.omx-qp-group-pill')].map((el) => el.textContent.trim()), ['全部', '通用', '研发', '排查'])

    await act(async () => {
      const devTab = [...getPop().querySelectorAll('.omx-qp-group-pill')].find((el) => el.textContent.trim() === '研发')
      devTab.click()
      await flushMicrotasks()
    })
    assert.deepEqual(getTitles(), ['代码审查'])

    await act(async () => {
      const allTab = [...getPop().querySelectorAll('.omx-qp-group-pill')].find((el) => el.textContent.trim() === '全部')
      allTab.click()
      await flushMicrotasks()
      setInputValue(getPop().querySelector('.omx-qp-search-input'), '根因')
      await flushMicrotasks()
    })
    assert.equal(getTitles().length, 2)

    await act(async () => {
      const search = getPop().querySelector('.omx-qp-search-input')
      search.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
      search.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await flushMicrotasks()
    })
    assert.equal(getPop(), null)
    assert.equal(insertedCalls.length, 2)

    // Quick insert with digit '1' and close with Escape
    await act(async () => {
      win.document.querySelector('[data-omx-qp-trigger="true"]').click()
    })
    await waitForActCondition(act, () => Boolean(getPop()?.querySelector('.omx-qp-search-input')), { label: 'reopen for digit 1' })
    await act(async () => {
      getPop().querySelector('.omx-qp-search-input').dispatchEvent(new win.KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true }))
    })
    await waitForActCondition(act, () => insertedCalls.length === 3, { label: 'digit 1 insert' })
    assert.equal(insertedCalls.length, 3)
    assert.match(insertedCalls[2].text, /先分析根因/)

    await act(async () => {
      win.document.querySelector('[data-omx-qp-trigger="true"]').click()
    })
    await waitForActCondition(act, () => Boolean(getPop()), { label: 'reopen for escape' })
    await act(async () => {
      win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await waitForActCondition(act, () => getPop() === null, { label: 'escape close' })
    assert.equal(getPop(), null)

    // 3. Create (with access_token & sk-demo123), edit, move, pin toggle, 2-click delete
    await act(async () => {
      win.document.querySelector('[data-omx-qp-trigger="true"]').click()
      await flushMicrotasks()
    })
    await act(async () => {
      const newBtn = [...getPop().querySelectorAll('button')].find((b) => b.textContent.includes('新建'))
      newBtn.click()
      await flushMicrotasks()
    })
    await act(async () => {
      setInputValue(getPop().querySelector('#omx-qp-title-input'), '鉴权排查')
      setInputValue(getPop().querySelector('#omx-qp-group-input'), '排查')
      setInputValue(getPop().querySelector('#omx-qp-content-input'), '排查 access_token 与 sk-demo123 日志脱敏逻辑')
      await flushMicrotasks()
    })
    await act(async () => {
      const saveBtn = [...getPop().querySelectorAll('button')].find((b) => b.textContent.trim() === '保存')
      saveBtn.click()
    })
    await waitForActCondition(act, () => getTitles().includes('鉴权排查'), { label: 'created item' })
    assert.equal(getTitles().includes('鉴权排查'), true)

    await act(async () => {
      const row = [...getPop().querySelectorAll('.omx-qp-row')].find((r) => r.textContent.includes('鉴权排查'))
      const editBtn = [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === '编辑')
      editBtn.click()
      await flushMicrotasks()
    })
    await act(async () => {
      setInputValue(getPop().querySelector('#omx-qp-title-input'), '令牌排查')
      await flushMicrotasks()
    })
    await act(async () => {
      const saveBtn = [...getPop().querySelectorAll('button')].find((b) => b.textContent.trim() === '保存')
      saveBtn.click()
    })
    await waitForActCondition(act, () => getTitles().includes('令牌排查'), { label: 'edited item' })
    assert.equal(getTitles().includes('令牌排查'), true)

    await act(async () => {
      const row = [...getPop().querySelectorAll('.omx-qp-row')].find((r) => r.textContent.includes('令牌排查'))
      row.querySelector('button[aria-label="上移"]').click()
    })
    await waitForActCondition(act, () => getTitles()[3] === '令牌排查', { label: 'moved up' })
    assert.equal(getTitles()[3], '令牌排查')

    await act(async () => {
      const row = [...getPop().querySelectorAll('.omx-qp-row')].find((r) => r.textContent.includes('令牌排查'))
      row.querySelector('button[aria-label="取消置顶"]').click()
    })
    await waitForActCondition(act, () => !getChips().includes('令牌排查'), { label: 'unpinned' })
    assert.equal(getChips().includes('令牌排查'), false)

    await act(async () => {
      const row = [...getPop().querySelectorAll('.omx-qp-row')].find((r) => r.textContent.includes('令牌排查'))
      const delBtn = [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === '删')
      delBtn.click()
      await flushMicrotasks()
    })
    const confirmBtn = [...getPop().querySelectorAll('button')].find((b) => b.textContent.trim() === '确认删?')
    assert.equal(Boolean(confirmBtn), true)
    await act(async () => {
      confirmBtn.click()
    })
    await waitForActCondition(act, () => !getTitles().includes('令牌排查'), { label: 'deleted' })
    assert.equal(getTitles().includes('令牌排查'), false)

    // 4. Collapse toggle
    await act(async () => {
      getPop().querySelector('[data-omx-qp-float-toggle="true"]').click()
    })
    await waitForActCondition(act, () => win.document.querySelector('[data-omx-qp-float-row="true"]') === null, { label: 'collapsed' })
    assert.equal(win.document.querySelector('[data-omx-qp-float-row="true"]'), null)
    await act(async () => {
      getPop().querySelector('[data-omx-qp-float-toggle="true"]').click()
    })
    await waitForActCondition(act, () => getChips().length === 4, { label: 'expanded' })
    assert.equal(getChips().length, 4)

    // 5. Export JSON + Import merge & replace
    await act(async () => {
      const exportBtn = [...getPop().querySelectorAll('button')].find((b) => b.textContent.trim() === '导出')
      exportBtn.click()
    })
    await waitForActCondition(act, () => downloadedNames.length === 1, { label: 'export download' })
    assert.equal(downloadedNames.length, 1)
    assert.match(downloadedNames[0], /^omnimux-quick-prompts-\d{4}-\d{2}-\d{2}\.json$/)
    assert.equal(revokedUrls.length, 0)
    const exportedText = await exportedBlobs[0].text()
    const exportedJson = JSON.parse(exportedText)
    assert.equal(exportedJson.version, 1)
    assert.equal(exportedJson.items.length, 4)

    await act(async () => {
      const importBtn = [...getPop().querySelectorAll('button')].find((b) => b.textContent.trim() === '导入')
      importBtn.click()
      await flushMicrotasks()
      setInputValue(getPop().querySelector('textarea[aria-label="导入提示词 JSON"]'), JSON.stringify({
        version: 1,
        items: [
          { id: 'qp-sync-1', title: '同步验证', group: '研发', pinned: true, content: '初始内容' },
          { title: '跳过项' },
        ],
      }))
      await flushMicrotasks()
    })
    assert.match(getPop().querySelector('.omx-qp-import-summary').textContent, /已解析 1 条提示词，1 个分类（跳过 1 条无效项）/)

    await act(async () => {
      const confirmImport = [...getPop().querySelectorAll('button')].find((b) => b.textContent.trim() === '确认导入')
      confirmImport.click()
    })
    await waitForActCondition(act, () => getTitles().length === 5, { label: 'merge import' })
    assert.equal(getTitles().length, 5)
    assert.equal(getTitles().includes('同步验证'), true)

    await act(async () => {
      const importBtn = [...getPop().querySelectorAll('button')].find((b) => b.textContent.trim() === '导入')
      importBtn.click()
      await flushMicrotasks()
    })
    await act(async () => {
      setInputValue(getPop().querySelector('textarea[aria-label="导入提示词 JSON"]'), JSON.stringify([
        { id: 'qp-only-1', title: '唯一条目', group: '通用', pinned: true, content: '覆盖后正文' },
      ]))
      const replaceRadio = getPop().querySelectorAll('input[type="radio"]')[1]
      replaceRadio.click()
      await flushMicrotasks()
    })
    await act(async () => {
      const confirmImport = [...getPop().querySelectorAll('button')].find((b) => b.textContent.trim() === '确认导入')
      confirmImport.click()
    })
    await waitForActCondition(act, () => getTitles().length === 1, { label: 'replace import' })
    assert.deepEqual(getTitles(), ['唯一条目'])

    // 6. External Asset Library .md edit + hub event triggers live refresh
    const loaded = await quickPrompts.load()
    const target = loaded.items[0]
    await library.writeTextFile(target.assetId, target.fileId, target.fileName, {
      content: '资产库外部更新正文',
      force: true,
    })
    await act(async () => {
      win.__omnimuxHubEvents.emit({ type: 'omnimux:assets:changed' })
    })
    await waitForActCondition(act, () => {
      const previews = [...getPop().querySelectorAll('.omx-qp-row-preview')].map((el) => el.textContent.trim())
      return previews.some((p) => p.includes('资产库外部更新正文'))
    }, { label: 'external sync' })
    const previews = [...getPop().querySelectorAll('.omx-qp-row-preview')].map((el) => el.textContent.trim())
    assert.deepEqual(previews, ['资产库外部更新正文'])

    // 7. Mutation network rejection is caught cleanly and surfaced via notice (no unhandled rejection)
    const realFetch = globalThis.fetch
    globalThis.fetch = async () => { throw new Error('offline-test') }
    await act(async () => {
      getPop().querySelector('[data-omx-qp-float-toggle="true"]').click()
    })
    await waitForActCondition(act, () => getPop().textContent.includes('offline-test'), { label: 'mutation failure notice' })
    assert.match(getPop().textContent, /offline-test/)
    globalThis.fetch = realFetch
  } finally {
    await act(async () => {
      rootHandle.unmount()
    })
    mod.resetGlobalQuickPromptsStore()
    globalThis.fetch = originalFetch
    globalThis.URL.createObjectURL = originalCreateObjectURL
    globalThis.URL.revokeObjectURL = originalRevokeObjectURL
    win.HTMLAnchorElement.prototype.click = originalAnchorClick
    dom.window.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('QuickPromptsPopover renders recoverable error alert and retries on load failure', async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  })
  const win = installDomGlobals(dom)
  const originalFetch = globalThis.fetch
  let failLoad = true
  globalThis.fetch = async () => {
    if (failLoad) throw new Error('network-down')
    return {
      ok: true,
      status: 200,
      json: async () => ({
        version: 1,
        rev: 1,
        ui: { collapsed: false },
        items: [{ id: 'qp-r1', title: '恢复后条目', group: '通用', pinned: true, content: '已恢复内容' }],
      }),
    }
  }
  const React = pluginRequire('react')
  const { act } = React
  const { createRoot } = pluginRequire('react-dom/client')
  const mod = await bundleEntry(`
    export { QuickPromptsTrigger } from './quick-prompts/QuickPromptsTrigger.jsx'
    export { resetGlobalQuickPromptsStore } from './quick-prompts/store.js'
    export { zh } from './locales.js'
  `)
  const t = (key) => (Object.prototype.hasOwnProperty.call(mod.zh, key) ? mod.zh[key] : key)
  const rootHandle = createRoot(win.document.getElementById('root'))
  const getPop = () => win.document.querySelector('[data-omx-qp-popover="true"]')
  try {
    await act(async () => {
      rootHandle.render(React.createElement(mod.QuickPromptsTrigger, { sessionId: 's-err', t }))
    })
    await act(async () => {
      win.document.querySelector('[data-omx-qp-trigger="true"]').click()
    })
    await waitForActCondition(act, () => Boolean(getPop()?.querySelector('[role="alert"]')), { label: 'error alert' })
    assert.match(getPop().querySelector('[role="alert"]').textContent, /network-down/)
    failLoad = false
    await act(async () => {
      const retryBtn = [...getPop().querySelectorAll('button')].find((b) => b.textContent.trim() === '重试')
      retryBtn.click()
    })
    await waitForActCondition(act, () => getPop()?.textContent.includes('恢复后条目'), { label: 'recovered row' })
    assert.equal(getPop().querySelector('[role="alert"]'), null)
  } finally {
    await act(async () => {
      rootHandle.unmount()
    })
    mod.resetGlobalQuickPromptsStore()
    globalThis.fetch = originalFetch
    dom.window.close()
  }
})

test('Quick Prompts dock order renders strictly above task, goal, queue, and hero dock bars', async () => {
  assert.equal(typeof registeredDockOrder, 'number', 'expected dock order captured from apply(ctx) test')
  const dockOrder = registeredDockOrder

  const heroBlockMatch = QUICK_PROMPTS_CSS.match(/\[data-phase='hero'\]\s+\.omx-qp-float-row\s*\{([^}]*)\}/)
  assert.ok(heroBlockMatch, 'expected hero rule block for .omx-qp-float-row')
  assert.equal(/\border\s*:/.test(heroBlockMatch[1]), false, 'hero .omx-qp-float-row must not override flex order')
  assert.match(heroBlockMatch[1], /margin-top:\s*4px/)
  assert.match(QUICK_PROMPTS_CSS, /max-height:\s*min\(560px,\s*calc\(100vh\s*-\s*var\(--omnimux-qp-bottom,\s*88px\)\s*-\s*16px\)\)/)

  const layoutProbe = (name, { phase, starterHost, includeHeroRows }) => {
    const entries = [
      { id: 'omnimux-quick-prompts-bar', order: dockOrder, html: '<div class="omx-qp-float-row" data-omx-qp-float-row="true"><button type="button" class="omx-qp-chip">先分析</button></div>' },
      { id: 'task-panel', order: 0, html: '<div class="task-bar" data-testid="todo-panel">任务</div>' },
      ...(phase === 'active'
        ? [
            { id: 'goal', order: 10, html: '<div class="goal-bar" data-testid="goal-panel">目标</div>' },
            { id: 'queue', order: 20, html: '<div class="queue-bar" data-testid="queue-panel">队列</div>' },
          ]
        : [
            { id: 'omnimux-quick-shortcuts', order: 105, html: '<div class="omx-quick-shortcuts" data-testid="hero-shortcuts">快捷方式</div>' },
          ]),
    ].sort((a, b) => a.order - b.order)

    return runStyleDomProbe({
      name,
      styles: `
        :root {
          --dsh-composer-card-max-width: 712px;
          --dsh-composer-side-clearance: 16px;
          --dsw-alias-interactive-bg-hover: rgba(255,255,255,0.08);
          --dsw-alias-label-secondary: #cfd3d6;
        }
        * { box-sizing: border-box; }
        body { margin: 0; }
        .composerStack { --dsh-composer-stack-gap: 6px; display: flex; flex-direction: column; gap: var(--dsh-composer-stack-gap); width: 744px; margin: 0 auto; }
        .heroWorkspaceRow { height: 28px; margin-bottom: -8px !important; }
        .task-bar, .goal-bar, .queue-bar, .omx-quick-shortcuts { height: 32px; width: 680px; margin: 0 auto; }
        .queue-bar { margin-bottom: calc(0px - var(--dsh-composer-stack-gap) - 3px); }
        [data-omnimux-starter-host] [data-slot="conversation.composer.bar"] > * { order: 2; }
        [data-phase='hero'] .omx-quick-shortcuts { order: 3; }
        [data-composer-card] { height: 96px; width: 712px; margin: 0 auto; }
        ${QUICK_PROMPTS_CSS}
      `,
      html: `
        <div data-phase="${phase}" ${starterHost ? 'data-omnimux-starter-host=""' : ''}>
          <div data-composer-seat="">
            <div class="composerStack">
              ${includeHeroRows ? '<div class="heroWorkspaceRow" data-testid="ws-row">选择工作区</div>' : ''}
              <div data-slot="conversation.input.dock" style="display:contents">
                ${entries.map((entry) => `<div data-slot-item="" style="display:contents">${entry.html}</div>`).join('\n')}
              </div>
              <div data-slot="conversation.composer.bar" style="display:contents">
                <div data-composer-card="">输入框</div>
              </div>
            </div>
          </div>
        </div>
      `,
      measure: () => {
        const rect = (sel) => {
          const el = document.querySelector(sel)
          if (!el) return null
          const b = el.getBoundingClientRect()
          return { top: b.top, bottom: b.bottom }
        }
        return {
          wsRow: rect('[data-testid="ws-row"]'),
          floatRow: rect('[data-omx-qp-float-row="true"]'),
          taskBar: rect('[data-testid="todo-panel"]'),
          goal: rect('[data-testid="goal-panel"]'),
          queue: rect('[data-testid="queue-panel"]'),
          card: rect('[data-composer-card]'),
          shortcuts: rect('[data-testid="hero-shortcuts"]'),
        }
      },
    })
  }

  const active = layoutProbe('qp-dock-active-order', { phase: 'active', starterHost: false, includeHeroRows: false })
  assert.ok(active.floatRow.bottom <= active.taskBar.top, `active floatRow (${active.floatRow.bottom}) must be above task bar (${active.taskBar.top})`)
  assert.ok(active.taskBar.bottom <= active.goal.top, `active task bar (${active.taskBar.bottom}) must be above goal (${active.goal.top})`)
  assert.ok(active.goal.bottom <= active.queue.top, `active goal (${active.goal.bottom}) must be above queue (${active.queue.top})`)
  assert.ok(active.queue.top < active.card.top, `active queue (${active.queue.top}) must be above card (${active.card.top})`)

  for (const [label, starterHost] of [['hero-nonstarter', false], ['hero-starter', true]]) {
    const hero = layoutProbe(`qp-dock-${label}`, { phase: 'hero', starterHost, includeHeroRows: true })
    assert.ok(hero.wsRow.bottom <= hero.floatRow.top, `${label} wsRow (${hero.wsRow.bottom}) must not overlap floatRow (${hero.floatRow.top})`)
    assert.ok(hero.floatRow.bottom <= hero.taskBar.top, `${label} floatRow (${hero.floatRow.bottom}) must be above task bar (${hero.taskBar.top})`)
    assert.ok(hero.taskBar.bottom <= hero.card.top, `${label} task bar (${hero.taskBar.bottom}) must be above card (${hero.card.top})`)
    assert.ok(hero.card.bottom <= hero.shortcuts.top, `${label} card (${hero.card.bottom}) must be above shortcuts (${hero.shortcuts.top})`)
  }
})

test('QuickPromptsPopover anchors above visible dock bars and clamps bottomOffset on short viewports', async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  })
  const win = installDomGlobals(dom)
  const originalFetch = globalThis.fetch
  let collapsed = false
  globalThis.fetch = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase()
    if (method === 'POST') {
      const body = JSON.parse(String(init.body || '{}'))
      if (body.action === 'set_ui') collapsed = Boolean(body.collapsed)
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        version: 1,
        rev: 1,
        ui: { collapsed },
        items: [{ id: 'qp-pos-1', title: '定位项', group: '通用', pinned: true, content: '定位内容' }],
      }),
    }
  }
  const React = pluginRequire('react')
  const { act } = React
  const { createRoot } = pluginRequire('react-dom/client')
  const mod = await bundleEntry(`
    export { QuickPromptsFloatRow } from './quick-prompts/QuickPromptsFloatRow.jsx'
    export { QuickPromptsTrigger } from './quick-prompts/QuickPromptsTrigger.jsx'
    export { resetGlobalQuickPromptsStore } from './quick-prompts/store.js'
    export { zh } from './locales.js'
  `)
  const dict = new Map(Object.entries(mod.zh))
  const t = (key) => (dict.has(key) ? dict.get(key) : key)
  const mockRect = (top, bottom, left = 100, right = 700) => ({
    top,
    bottom,
    left,
    right,
    width: right - left,
    height: bottom - top,
    x: left,
    y: top,
    toJSON() {},
  })

  let floatTop = 408
  let taskBarTop = 440
  let cardTop = 670
  win.innerHeight = 800
  win.innerWidth = 1280

  const App = () => React.createElement(
    'div',
    { 'data-composer-seat': '', 'data-phase': 'active' },
    React.createElement(
      'div',
      { 'data-slot': 'conversation.input.dock' },
      React.createElement(
        'div',
        { 'data-slot-item': '' },
        React.createElement(mod.QuickPromptsFloatRow, { sessionId: 's-pos', t }),
      ),
      React.createElement(
        'div',
        { 'data-slot-item': '' },
        React.createElement('div', { 'data-testid': 'todo-panel' }, '任务'),
      ),
      React.createElement(
        'div',
        { 'data-slot-item': '' },
        React.createElement('div', { 'data-testid': 'below-shortcuts' }, '快捷方式'),
      ),
    ),
    React.createElement(
      'div',
      { 'data-composer-card': '' },
      React.createElement(mod.QuickPromptsTrigger, { sessionId: 's-pos', t }),
    ),
  )

  const rootHandle = createRoot(win.document.getElementById('root'))
  const getPop = () => win.document.querySelector('[data-omx-qp-popover="true"]')
  const patchRects = () => {
    const floatEl = win.document.querySelector('[data-omx-qp-float-row="true"]')
    if (floatEl) {
      floatEl.getClientRects = () => [mockRect(floatTop, floatTop + 26)]
      floatEl.getBoundingClientRect = () => mockRect(floatTop, floatTop + 26)
    }
    const taskBarEl = win.document.querySelector('[data-testid="todo-panel"]')
    taskBarEl.getClientRects = () => [mockRect(taskBarTop, taskBarTop + 148)]
    taskBarEl.getBoundingClientRect = () => mockRect(taskBarTop, taskBarTop + 148)
    const belowEl = win.document.querySelector('[data-testid="below-shortcuts"]')
    belowEl.getClientRects = () => [mockRect(cardTop + 120, cardTop + 150)]
    belowEl.getBoundingClientRect = () => mockRect(cardTop + 120, cardTop + 150)
    const cardEl = win.document.querySelector('[data-composer-card]')
    cardEl.getBoundingClientRect = () => mockRect(cardTop, cardTop + 110)
    const trigEl = win.document.querySelector('[data-omx-qp-trigger="true"]')
    trigEl.getBoundingClientRect = () => mockRect(cardTop + 70, cardTop + 98, 600, 628)
  }

  try {
    await act(async () => {
      rootHandle.render(React.createElement(App))
      await flushMicrotasks()
    })
    await waitForActCondition(act, () => Boolean(win.document.querySelector('[data-omx-qp-float-row="true"]')), { label: 'float row ready' })
    patchRects()

    await act(async () => {
      win.document.querySelector('[data-omx-qp-trigger="true"]').click()
    })
    await waitForActCondition(act, () => getPop()?.style.getPropertyValue('--omnimux-qp-bottom') === `${800 - floatTop + 8}px`, { label: 'popover positioned with float row' })
    assert.equal(getPop().style.getPropertyValue('--omnimux-qp-bottom'), `${800 - floatTop + 8}px`)

    // Collapse float row; anchor should still clear TodoPanel top (440) rather than dropping to cardTop (670)
    await act(async () => {
      getPop().querySelector('[data-omx-qp-float-toggle="true"]').click()
    })
    await waitForActCondition(act, () => !win.document.querySelector('[data-omx-qp-float-row="true"]'), { label: 'float row collapsed' })
    patchRects()
    await act(async () => {
      win.dispatchEvent(new win.Event('resize'))
    })
    await waitForActCondition(act, () => getPop()?.style.getPropertyValue('--omnimux-qp-bottom') === `${800 - taskBarTop + 8}px`, { label: 'popover clears task bar after collapse' })
    assert.equal(getPop().style.getPropertyValue('--omnimux-qp-bottom'), `${800 - taskBarTop + 8}px`)

    // Short viewport clamp: innerHeight=500, taskBarTop=120 -> 500 - 120 + 8 = 388 clamped to 500 - 220 = 280px
    win.innerHeight = 500
    taskBarTop = 120
    cardTop = 380
    patchRects()
    await act(async () => {
      win.dispatchEvent(new win.Event('resize'))
    })
    await waitForActCondition(act, () => getPop()?.style.getPropertyValue('--omnimux-qp-bottom') === '280px', { label: 'popover clamped on short viewport' })
    assert.equal(getPop().style.getPropertyValue('--omnimux-qp-bottom'), '280px')

    // Top-seated home viewport: card sits near top -> popover opens below card with --omnimux-qp-top
    const seatEl = win.document.querySelector('[data-composer-seat]')
    seatEl.setAttribute('data-omnimux-starter-host', '')
    win.innerHeight = 900
    cardTop = 220
    floatTop = 186
    taskBarTop = 200
    patchRects()
    await act(async () => {
      win.dispatchEvent(new win.Event('resize'))
    })
    await waitForActCondition(act, () => getPop()?.getAttribute('data-placement') === 'bottom', { label: 'popover flips below on top composer' })
    assert.equal(getPop().getAttribute('data-placement'), 'bottom')
    assert.equal(getPop().style.getPropertyValue('--omnimux-qp-top'), '338px')
    assert.equal(getPop().style.getPropertyValue('--omnimux-qp-bottom'), '')

    // Tight below space (spaceBelow = 168): topOffset must stay strictly below card bottom (732)
    cardTop = 622
    floatTop = 588
    taskBarTop = 600
    patchRects()
    await act(async () => {
      win.dispatchEvent(new win.Event('resize'))
    })
    await waitForActCondition(act, () => getPop()?.style.getPropertyValue('--omnimux-qp-top') === '740px', { label: 'popover stays below card border on tight space' })
    assert.equal(getPop().style.getPropertyValue('--omnimux-qp-top'), '740px')
  } finally {
    await act(async () => {
      rootHandle.unmount()
    })
    mod.resetGlobalQuickPromptsStore()
    globalThis.fetch = originalFetch
    dom.window.close()
  }
})
