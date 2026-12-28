import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { JSDOM } from 'jsdom'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

const clientDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(clientDir, '..', '..')
const bundlePath = join(packageRoot, 'lib', 'client.studio.js')
const req = createRequire(import.meta.url)

function extractInjectedCss(bundleText, stylesheetRelPath) {
  const marker = `omnimux-clip-css:${stylesheetRelPath}`
  const idx = bundleText.indexOf(marker)
  assert.notEqual(idx, -1, `Expected stylesheet marker ${marker} in lib/client.js`)
  const tail = bundleText.slice(idx, idx + 300)
  const match = /\.textContent\s*=\s*(["'`])/.exec(tail)
  assert.notEqual(match, null, `Expected textContent assignment after ${marker}`)
  const quote = match[1]
  const literalStart = idx + match.index + match[0].length - 1
  let end = literalStart + 1
  while (end < bundleText.length) {
    const ch = bundleText[end]
    if (ch === '\\') {
      end += 2
      continue
    }
    if (ch === quote) {
      end += 1
      break
    }
    end += 1
  }
  const literal = bundleText.slice(literalStart, end)
  if (quote === '"') return JSON.parse(literal)
  if (quote === "'") {
    return JSON.parse(`"${literal.slice(1, -1).replace(/\\x([0-9a-fA-F]{2})|\\.|"/g, (m, hex) => (hex ? `\\u00${hex}` : m === '"' ? '\\"' : m === "\\'" ? "'" : m))}"`)
  }
  return literal.slice(1, -1).replace(/\\([\\`$])/g, '$1')
}

function resolveVendorFile(base, rest) {
  const candidates = rest
    ? [
        join(base, `${rest}.ts`),
        join(base, `${rest}.tsx`),
        join(base, `${rest}.js`),
        join(base, rest, 'index.ts'),
        join(base, rest, 'index.tsx'),
        join(base, rest, 'index.js'),
        join(base, rest),
      ]
    : [
        join(base, 'index.ts'),
        join(base, 'index.tsx'),
        join(base, 'index.js'),
      ]
  return candidates.find((file) => existsSync(file))
}

test('E2E: ProOnlyDroppedFrameIndicator unmounts and unsubscribes in Simple Mode while preserving Pro preferences', async () => {
  const openreelDir = join(clientDir, 'openreel')
  const entry = `
    export { ProOnlyDroppedFrameIndicator } from ${JSON.stringify(join(clientDir, 'openreel', 'web', 'components', 'editor', 'preview', 'ProgramMonitorOverlays.tsx'))};
    export { useDroppedFrameIndicatorPrefs } from ${JSON.stringify(join(clientDir, 'openreel', 'web', 'components', 'editor', 'preview', 'dropped-frame-indicator-state.ts'))};
    export { DroppedFrameCounter } from ${JSON.stringify(join(clientDir, 'openreel', 'core', 'playback', 'dropped-frame-counter.ts'))};
    export { EditorPortalRoot } from ${JSON.stringify(join(clientDir, 'openreel', 'ui', 'lib', 'portal-root.tsx'))};
    export {
      CLIP_UI_MODE_STORAGE_KEY,
      resetClipUiModeForTest,
      setClipUiMode,
    } from ${JSON.stringify(join(clientDir, 'simple-mode', 'uiModeStore.js'))};
  `

  const packages = new Map([
    ['@openreel/core', join(openreelDir, 'core')],
    ['@openreel/ui', join(openreelDir, 'ui')],
  ])

  const testResolvePlugin = {
    name: 'clip-dropped-frame-test-resolve',
    setup(build) {
      build.onResolve({ filter: /^@openreel\/core\/video\/scopes-extra$/ }, () => ({
        path: 'scopes-extra-stub',
        namespace: 'stub-overlay-siblings',
      }))
      build.onResolve({ filter: /\?(?:worker&url|clip-worker|url)$/ }, (args) => ({
        path: args.path,
        namespace: 'stub-asset-url',
      }))
      build.onLoad({ filter: /.*/, namespace: 'stub-asset-url' }, () => ({
        contents: 'export default "";',
        loader: 'js',
      }))
      build.onResolve({ filter: /\/decode-worker$/ }, () => ({
        path: 'decode-worker-stub',
        namespace: 'stub-decode-worker',
      }))
      build.onLoad({ filter: /.*/, namespace: 'stub-decode-worker' }, () => ({
        contents: 'export function createDecodeWorkerUrl() { return ""; }',
        loader: 'js',
      }))
      build.onResolve({ filter: /^@openreel\/(?:core|ui)(?:\/|$)/ }, (args) => {
        const [scope, name, ...segments] = args.path.split('/')
        const dir = packages.get(`${scope}/${name}`)
        const file = dir && resolveVendorFile(dir, segments.join('/'))
        if (!file) return { errors: [{ text: `Cannot resolve ${args.path}` }] }
        return { path: file }
      })
      build.onResolve(
        {
          filter: /\/(?:services\/keyboard-shortcuts|services\/comparison-service|bridges\/effects-bridge|scopes\/preview-canvas-registry|program-frame-control|WhiteBalanceEyedropperLayer)$/,
        },
        (args) => ({
          path: args.path,
          namespace: 'stub-overlay-siblings',
        }),
      )
      build.onLoad({ filter: /.*/, namespace: 'stub-overlay-siblings' }, (args) => {
        if (args.path === 'scopes-extra-stub') {
          return { contents: 'export const applyFalseColor = (f) => f.data; export const FALSE_COLOR_BANDS = [];', loader: 'js' }
        }
        if (args.path.endsWith('keyboard-shortcuts')) {
          return { contents: 'export const isEditorShortcutEvent = () => false;', loader: 'js' }
        }
        if (args.path.endsWith('comparison-service')) {
          return { contents: 'export const getReferenceImage = () => null; export const refreshReference = async () => {};', loader: 'js' }
        }
        if (args.path.endsWith('effects-bridge')) {
          return { contents: 'export const getEffectsBridge = () => ({ setTransientEffectParams() {} });', loader: 'js' }
        }
        if (args.path.endsWith('preview-canvas-registry')) {
          return { contents: 'export const getPreviewCanvas = () => null;', loader: 'js' }
        }
        if (args.path.endsWith('program-frame-control')) {
          return { contents: 'export const refreshProgramFrame = async () => {};', loader: 'js' }
        }
        if (args.path.endsWith('WhiteBalanceEyedropperLayer')) {
          return { contents: 'export const WhiteBalanceEyedropperLayer = () => null;', loader: 'js' }
        }
        return { contents: '', loader: 'js' }
      })
    },
  }

  const built = await esbuild.build({
    stdin: {
      contents: entry,
      resolveDir: packageRoot,
      loader: 'js',
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'es2022',
    jsx: 'automatic',
    write: false,
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', 'zustand', 'zustand/*'],
    plugins: [testResolvePlugin],
    nodePaths: [resolve(packageRoot, 'node_modules'), resolve(packageRoot, '../../node_modules')],
    logLevel: 'silent',
  })

  const dom = new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', {
    url: 'http://127.0.0.1/',
  })
  const prevKeys = [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'Element',
    'Node',
    'MutationObserver',
    'Event',
    'CustomEvent',
    'KeyboardEvent',
    'StorageEvent',
    'IS_REACT_ACT_ENVIRONMENT',
  ]
  const prevDescriptors = new Map(prevKeys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]))
  const prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const storageMap = new Map()
  const storageListeners = new Set()
  const fakeStorage = {
    getItem(key) { return storageMap.has(key) ? storageMap.get(key) : null },
    setItem(key, val) { storageMap.set(key, String(val)) },
    removeItem(key) { storageMap.delete(key) },
  }
  const origAdd = dom.window.addEventListener.bind(dom.window)
  const origRemove = dom.window.removeEventListener.bind(dom.window)
  dom.window.addEventListener = (type, fn, opts) => {
    if (type === 'storage') storageListeners.add(fn)
    return origAdd(type, fn, opts)
  }
  dom.window.removeEventListener = (type, fn, opts) => {
    if (type === 'storage') storageListeners.delete(fn)
    return origRemove(type, fn, opts)
  }
  Object.defineProperty(globalThis, 'window', { value: dom.window, configurable: true })
  Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true })
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  Object.defineProperty(globalThis, 'HTMLElement', { value: dom.window.HTMLElement, configurable: true })
  Object.defineProperty(globalThis, 'Element', { value: dom.window.Element, configurable: true })
  Object.defineProperty(globalThis, 'Node', { value: dom.window.Node, configurable: true })
  Object.defineProperty(globalThis, 'MutationObserver', { value: dom.window.MutationObserver, configurable: true })
  Object.defineProperty(globalThis, 'Event', { value: dom.window.Event, configurable: true })
  Object.defineProperty(globalThis, 'CustomEvent', { value: dom.window.CustomEvent, configurable: true })
  Object.defineProperty(globalThis, 'KeyboardEvent', { value: dom.window.KeyboardEvent, configurable: true })
  Object.defineProperty(globalThis, 'StorageEvent', { value: dom.window.StorageEvent, configurable: true })
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true })
  Object.defineProperty(globalThis, 'localStorage', { value: fakeStorage, configurable: true })

  const React = req('react')
  const { createRoot } = req('react-dom/client')
  let root = null

  try {
    const modExports = {}
    const modObj = { exports: modExports }
    const compiled = new Function('exports', 'require', 'module', built.outputFiles[0].text)
    compiled(modExports, req, modObj)
    const mod = modObj.exports

    const container = dom.window.document.getElementById('mount')
    root = createRoot(container)
    const prefStorageKey = 'openreel-dropped-frame-indicator'

    for (const enabled of [true, false]) {
      for (const droppedFrames of [0, 1, 5, 42]) {
        const counter = new mod.DroppedFrameCounter()
        if (droppedFrames > 0) counter.increment(droppedFrames)
        let activeSubscribers = 0
        const source = {
          getDroppedFrames: () => counter.count,
          resetDroppedFrames: () => counter.reset(),
          subscribeDroppedFrames: (listener) => {
            activeSubscribers += 1
            const unsub = counter.subscribe(listener)
            return () => {
              activeSubscribers -= 1
              unsub()
            }
          },
        }

        await React.act(async () => {
          mod.resetClipUiModeForTest({ mode: 'simple', drawerOpen: true })
          mod.useDroppedFrameIndicatorPrefs.getState().setEnabled(enabled)
          root.render(
            React.createElement(
              mod.EditorPortalRoot.Provider,
              { value: container },
              React.createElement(mod.ProOnlyDroppedFrameIndicator, { source }),
            ),
          )
        })

        const expectedPersistedPref = fakeStorage.getItem(prefStorageKey)
        assert.equal(
          JSON.parse(expectedPersistedPref ?? '{}').state?.enabled,
          enabled,
          `persisted preference must reflect enabled=${enabled}`,
        )

        assert.equal(
          Boolean(container.querySelector('[data-testid="dropped-frame-indicator"]')),
          false,
          `simple mode must not mount indicator (enabled=${enabled}, drops=${droppedFrames})`,
        )
        assert.equal(activeSubscribers, 0, `simple mode must hold zero dropped-frame subscribers (enabled=${enabled}, drops=${droppedFrames})`)

        await React.act(async () => {
          mod.setClipUiMode('pro', { persist: false })
        })

        const indicator = container.querySelector('[data-testid="dropped-frame-indicator"]')
        assert.equal(Boolean(indicator), true, `pro mode must mount indicator (enabled=${enabled}, drops=${droppedFrames})`)
        assert.equal(
          Boolean(indicator.closest('[data-clip-pro-only="true"]')),
          true,
          'pro mode indicator must sit inside data-clip-pro-only="true" wrapper',
        )
        assert.equal(activeSubscribers, 1, 'pro mode must hold exactly one dropped-frame subscriber')
        const expectedTone = !enabled ? 'off' : droppedFrames === 0 ? 'green' : 'yellow'
        assert.equal(indicator.getAttribute('data-tone'), expectedTone)
        const countEl = indicator.querySelector('[data-testid="dropped-frame-count"]')
        assert.equal(countEl ? countEl.textContent : '', enabled ? String(droppedFrames) : '')

        await React.act(async () => {
          mod.setClipUiMode('simple', { persist: false })
        })

        assert.equal(Boolean(container.querySelector('[data-testid="dropped-frame-indicator"]')), false)
        assert.equal(activeSubscribers, 0)
        assert.equal(
          mod.useDroppedFrameIndicatorPrefs.getState().enabled,
          enabled,
          'switching pro -> simple must preserve in-memory Pro indicator preference',
        )
        assert.equal(
          fakeStorage.getItem(prefStorageKey),
          expectedPersistedPref,
          'switching pro -> simple must preserve persisted Pro indicator preference in storage',
        )

        // Cross-tab storage sync switching pro -> simple must also unmount and unsubscribe
        await React.act(async () => {
          mod.setClipUiMode('pro', { persist: false })
        })
        assert.equal(activeSubscribers, 1)
        assert.equal(mod.useDroppedFrameIndicatorPrefs.getState().enabled, enabled)
        await React.act(async () => {
          for (const listener of [...storageListeners]) {
            listener({ key: mod.CLIP_UI_MODE_STORAGE_KEY, newValue: 'simple' })
          }
        })
        assert.equal(Boolean(container.querySelector('[data-testid="dropped-frame-indicator"]')), false)
        assert.equal(activeSubscribers, 0)
        assert.equal(mod.useDroppedFrameIndicatorPrefs.getState().enabled, enabled)
        assert.equal(fakeStorage.getItem(prefStorageKey), expectedPersistedPref)
      }
    }
  } finally {
    if (root) {
      await React.act(async () => {
        root.unmount()
      })
    }
    dom.window.close()
    for (const [key, descriptor] of prevDescriptors.entries()) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
    if (prevLocalStorage) Object.defineProperty(globalThis, 'localStorage', prevLocalStorage)
    else delete globalThis.localStorage
  }
})

test('E2E: Chromium CSS probe hides pro-only dropped frame indicator wrapper in Simple Mode and keeps it visible in Pro Mode', () => {
  assert.equal(existsSync(bundlePath), true, 'Built client bundle lib/client.js must exist before E2E check')
  const bundle = readFileSync(bundlePath, 'utf8')
  const styles = [
    extractInjectedCss(bundle, 'openreel/web/index.css'),
    extractInjectedCss(bundle, 'theme/dsw-map.css'),
    extractInjectedCss(bundle, 'simple-mode/simple-mode.css'),
  ].join('\n')

  const cases = [
    { id: 'st-simple-dark-760', entry: 'standalone', uiMode: 'simple', theme: 'dark', width: 760 },
    { id: 'st-simple-light-390', entry: 'standalone', uiMode: 'simple', theme: 'light', width: 390 },
    { id: 'cv-simple-dark-760', entry: 'canvas', uiMode: 'simple', theme: 'dark', width: 760 },
    { id: 'cv-simple-light-390', entry: 'canvas', uiMode: 'simple', theme: 'light', width: 390 },
    { id: 'st-pro-dark-760', entry: 'standalone', uiMode: 'pro', theme: 'dark', width: 760 },
    { id: 'st-pro-light-390', entry: 'standalone', uiMode: 'pro', theme: 'light', width: 390 },
    { id: 'cv-pro-dark-760', entry: 'canvas', uiMode: 'pro', theme: 'dark', width: 760 },
    { id: 'cv-pro-light-390', entry: 'canvas', uiMode: 'pro', theme: 'light', width: 390 },
  ]

  const html = cases.map((c) => `
    <div id="${c.id}" class="openreel-studio-root omnimux-clip-stage" data-clip-mode="${c.entry}" data-clip-ui-mode="${c.uiMode}" data-theme="${c.theme}" style="position:relative;width:${c.width}px;height:140px;margin-bottom:8px;">
      <div class="preview-box" style="position:relative;width:100%;height:100%;">
        <div class="contents" data-clip-pro-only="true">
          <div class="absolute right-2 top-2 z-10" data-testid="dropped-frame-indicator" data-tone="yellow">
            <button type="button" class="flex h-5 items-center gap-1 rounded-full bg-black/40 px-1.5 text-[10px] font-medium leading-none text-white/90">
              <span class="inline-block h-2 w-2 rounded-full bg-amber-400"></span>
              <span data-testid="dropped-frame-count">5</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  `).join('\n')

  const measured = runStyleDomProbe({
    name: 'clip-simple-mode-dropped-frame',
    viewportHeight: 1400,
    styles,
    html,
    measure: () => {
      const results = []
      for (const el of document.querySelectorAll('.openreel-studio-root')) {
        const preview = el.querySelector('.preview-box').getBoundingClientRect()
        const wrapper = el.querySelector('[data-clip-pro-only="true"]')
        const indicator = el.querySelector('[data-testid="dropped-frame-indicator"]')
        const indRect = indicator.getBoundingClientRect()
        results.push({
          id: el.id,
          wrapperDisplay: getComputedStyle(wrapper).display,
          width: indRect.width,
          height: indRect.height,
          left: indRect.left,
          right: indRect.right,
          top: indRect.top,
          bottom: indRect.bottom,
          previewLeft: preview.left,
          previewRight: preview.right,
          previewTop: preview.top,
          previewBottom: preview.bottom,
        })
      }
      return results
    },
  })

  for (const c of cases) {
    const r = measured.find((entry) => entry.id === c.id)
    assert.equal(Boolean(r), true, `Missing probe result for ${c.id}`)
    if (c.uiMode === 'simple') {
      assert.equal(r.wrapperDisplay, 'none', `${c.id} wrapper must be display:none in simple mode`)
      assert.equal(r.width, 0, `${c.id} indicator width must be 0 in simple mode`)
      assert.equal(r.height, 0, `${c.id} indicator height must be 0 in simple mode`)
    } else {
      assert.equal(r.wrapperDisplay, 'contents', `${c.id} wrapper must stay display:contents in pro mode`)
      assert.equal(r.width > 0 && r.height > 0, true, `${c.id} indicator must be visible in pro mode`)
      assert.equal(r.left >= r.previewLeft - 1, true, `${c.id} indicator must stay inside preview left bound`)
      assert.equal(r.right <= r.previewRight + 1, true, `${c.id} indicator must stay inside preview right bound`)
      assert.equal(r.top >= r.previewTop - 1 && r.bottom <= r.previewBottom + 1, true, `${c.id} indicator must stay inside preview vertical bounds`)
    }
  }
})
