import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { closeAppTab, openAppTab, bindNativeSidebar } from './projectCanvas.js'
import { forgetOpenAppTab, openAppTabIdFor } from './appLibrary.js'

const require = createRequire(import.meta.url)
const HERE = dirname(fileURLToPath(import.meta.url))

function makeStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) },
  }
}

describe('single-page AI App tab reuse, float preservation, draft cache, and async isolation', () => {
  let prevWindow
  let prevLocalStorage

  beforeEach(() => {
    prevWindow = globalThis.window
    prevLocalStorage = globalThis.localStorage
    const dom = new JSDOM('<div data-sidebar-right-session="s-1" id="s1"></div>', { url: 'https://example.test/' })
    const storage = makeStorage()
    const events = []
    const overlays = new Map()
    Object.defineProperty(dom.window, 'localStorage', { value: storage, configurable: true })
    dom.window.__omnimuxWorkbench = {
      updateTab(tabId, patch) {
        const prev = overlays.get(tabId) || {}
        overlays.set(tabId, {
          title: patch.title ?? prev.title,
          meta: { ...(prev.meta || {}), ...(patch.meta || {}) },
        })
        return true
      },
      getTabOverlay: (tabId) => overlays.get(tabId),
    }
    dom.window.addEventListener('omnimux-app-open', (ev) => events.push(ev.detail))
    globalThis.window = dom.window
    globalThis.window.__events = events
    globalThis.localStorage = storage
  })

  afterEach(() => {
    forgetOpenAppTab('app-tab-1')
    globalThis.window = prevWindow
    globalThis.localStorage = prevLocalStorage
  })

  it('openAppTab reuses a single omnimux-workflow:app tab across App A -> App B and keeps closeAppTab(A) scoped', () => {
    const openTabs = []
    const focusCalls = []
    let openCalls = 0
    let expanded = false
    let expandToggles = 0
    let activeTab = null
    const sidebarRight = {
      mounted: { getSnapshot: () => 's-1', subscribe: () => () => {} },
      openTabs: { getSnapshot: () => [...openTabs], subscribe: () => () => {} },
      active: () => activeTab,
      openTab(kind, opts) {
        openCalls += 1
        const tabId = 'app-tab-1'
        openTabs.push({ sessionId: 's-1', tabId, kind, title: opts?.params?.title })
        activeTab = { id: tabId, kind }
        expanded = true
      },
      focus(tabId) {
        focusCalls.push(tabId)
        activeTab = { id: tabId, kind: 'omnimux-workflow:app' }
      },
      close(tabId) {
        const idx = openTabs.findIndex((row) => row.tabId === tabId)
        if (idx >= 0) openTabs.splice(idx, 1)
        if (activeTab?.id === tabId) activeTab = null
      },
      isExpanded: () => expanded,
      toggleExpanded() {
        expandToggles += 1
        expanded = !expanded
      },
    }
    const dispose = bindNativeSidebar({ sidebarRight })
    try {
      assert.equal(openAppTab({ appId: 'app-a', metadata: { name: 'App A' } }), true)
      assert.equal(openCalls, 1)
      assert.equal(openTabs.length, 1)
      assert.equal(openAppTabIdFor('app-a'), 'app-tab-1')

      // Switching to App B must reuse app-tab-1 instead of opening a second tab.
      assert.equal(openAppTab({ appId: 'app-b', metadata: { name: 'App B' } }), true)
      assert.equal(openCalls, 1)
      assert.equal(openTabs.length, 1)
      assert.deepEqual(focusCalls, ['app-tab-1'])
      assert.equal(globalThis.window.__omnimuxWorkbench.getTabOverlay('app-tab-1')?.title, 'App B')
      assert.equal(globalThis.window.__omnimuxWorkbench.getTabOverlay('app-tab-1')?.meta?.appId, 'app-b')
      assert.equal(openAppTabIdFor('app-a'), '')
      assert.equal(openAppTabIdFor('app-b'), 'app-tab-1')
      assert.equal(globalThis.window.__events.at(-1)?.appId, 'app-b')

      // Closing App A must be a no-op while the single tab is showing App B.
      assert.equal(closeAppTab('app-a'), false)
      assert.equal(openTabs.length, 1)

      // Floating single app tab preserves collapsed docked column.
      expanded = false
      expandToggles = 0
      globalThis.window.document.getElementById('s1').innerHTML =
        '<div data-dockkit-host="float"><section data-dockkit-float="pf1" data-dockkit-content="app-tab-1"></section></div>'
      assert.equal(openAppTab({ appId: 'app-a', metadata: { name: 'App A Again' } }), true)
      assert.equal(expandToggles, 0)
      assert.equal(openAppTabIdFor('app-a'), 'app-tab-1')

      assert.equal(closeAppTab('app-a'), true)
      assert.equal(openTabs.length, 0)
    } finally {
      dispose()
    }
  })

  it('patchTaskRecordForApp and sanitizeScalarDraftValues isolate async updates and exclude Blob/blob URLs', async () => {
    const esbuild = require('esbuild')
    const outDir = mkdtempSync(join(HERE, '.tmp-single-page-app-test-'))
    const outFile = join(outDir, 'appTab.mjs')
    try {
      await esbuild.build({
        entryPoints: [join(HERE, 'AppTab.jsx')],
        bundle: true,
        format: 'esm',
        platform: 'browser',
        outfile: outFile,
        jsx: 'automatic',
        external: ['react', 'react-dom', 'react/jsx-runtime', 'dsh-ui-kit'],
        alias: {
          'dsh-ui-kit/duration-control': join(HERE, '../../../../../packages/dsh-ui-kit/lib/duration-control.js'),
        },
      })
      const {
        patchTaskRecordForApp,
        sanitizeScalarDraftValues,
        readCachedTasks,
        writeCachedTasks,
        clearAppFormDraftCacheForTests,
      } = await import(pathToFileURL(outFile).href)

      clearAppFormDraftCacheForTests()
      writeCachedTasks('app-a', [{ taskId: 't-a', appId: 'app-a', status: 'running' }])
      writeCachedTasks('app-b', [{ taskId: 't-b', appId: 'app-b', status: 'running' }])

      const visibleCalls = []
      // App A finishes while App B is currently displayed: must persist to app-a cache without calling setVisibleTasks.
      assert.equal(patchTaskRecordForApp({
        targetAppId: 'app-a',
        currentAppId: 'app-b',
        isMounted: true,
        taskId: 't-a',
        patch: { status: 'completed', outputs: { mediaUrl: 'https://example.com/a.mp4' } },
        setVisibleTasks: (next) => visibleCalls.push(next),
      }), true)
      assert.equal(visibleCalls.length, 0)
      assert.equal(readCachedTasks('app-a')[0].status, 'completed')
      assert.equal(readCachedTasks('app-b')[0].status, 'running')

      // Unmounted update also writes persisted cache without touching React state.
      assert.equal(patchTaskRecordForApp({
        targetAppId: 'app-b',
        currentAppId: 'app-b',
        isMounted: false,
        taskId: 't-b',
        patch: { status: 'failed', error: 'timeout' },
        setVisibleTasks: (next) => visibleCalls.push(next),
      }), true)
      assert.equal(visibleCalls.length, 0)
      assert.equal(readCachedTasks('app-b')[0].status, 'failed')

      // Matching mounted app updates both cache and visible state.
      assert.equal(patchTaskRecordForApp({
        targetAppId: 'app-b',
        currentAppId: 'app-b',
        isMounted: true,
        taskId: 't-b',
        patch: { status: 'completed' },
        setVisibleTasks: (next) => visibleCalls.push(next),
      }), true)
      assert.equal(visibleCalls.length, 1)
      assert.equal(visibleCalls[0][0].status, 'completed')

      const cleaned = sanitizeScalarDraftValues({
        prompt: 'hello world',
        duration: 5,
        hd: true,
        tags: ['cinematic', 'slow'],
        uploadPreview: 'blob:http://localhost/1234',
        uploadPreviewUpper: 'BLOB:http://localhost/1234',
        uploadJsonPayload: JSON.stringify({ name: 'pic.png', sub: '本地上传', url: 'blob:http://localhost/9999', source: 'upload', type: 'image' }),
        uploadJsonArray: [JSON.stringify({ url: 'blob:http://localhost/8888', source: 'upload' })],
        mixedList: ['ok', 'blob:http://localhost/5678'],
        plainBracedText: '{not json, keep me}',
        rawBlob: new Blob(['bytes'], { type: 'text/plain' }),
        nestedObj: { a: 1 },
      })
      assert.deepEqual(cleaned, {
        prompt: 'hello world',
        duration: 5,
        hd: true,
        tags: ['cinematic', 'slow'],
        plainBracedText: '{not json, keep me}',
      })
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  it('mounted AppTab keeps App B across stale extra.manifest, restores scalar draft A -> B -> A, and remounts App B cleanly', async () => {
    const prevDocument = globalThis.document
    const prevFetch = globalThis.fetch
    const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    const prevCustomEvent = globalThis.CustomEvent
    const prevHTMLElement = globalThis.HTMLElement
    globalThis.document = globalThis.window.document
    globalThis.CustomEvent = globalThis.window.CustomEvent
    globalThis.HTMLElement = globalThis.window.HTMLElement
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ models: [] }) })

    const esbuild = require('esbuild')
    const React = require('react')
    const { createRoot } = require('react-dom/client')
    const { act } = React
    const outDir = mkdtempSync(join(HERE, '.tmp-single-page-app-mount-'))
    const outFile = join(outDir, 'appTab.mjs')

    const manifestA = {
      appId: 'app-a',
      version: '1.0.0',
      metadata: { name: 'App Alpha', category: 'image' },
      formSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', title: 'Prompt Alpha' },
        },
        required: [],
      },
      fieldMappings: {},
    }
    const manifestB = {
      appId: 'app-b',
      version: '1.0.0',
      metadata: { name: 'App Beta', category: 'image' },
      formSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', title: 'Prompt Beta' },
        },
        required: [],
      },
      fieldMappings: {},
    }

    const host = globalThis.document.createElement('div')
    globalThis.document.body.appendChild(host)
    let root = null
    try {
      await esbuild.build({
        entryPoints: [join(HERE, 'AppTab.jsx')],
        bundle: true,
        format: 'esm',
        platform: 'browser',
        outfile: outFile,
        jsx: 'automatic',
        external: ['react', 'react-dom', 'react/jsx-runtime', 'dsh-ui-kit'],
        alias: {
          'dsh-ui-kit/duration-control': join(HERE, '../../../../../packages/dsh-ui-kit/lib/duration-control.js'),
        },
      })
      const { AppTab, clearAppFormDraftCacheForTests } = await import(pathToFileURL(outFile).href)
      clearAppFormDraftCacheForTests()

      const staleTabPropA = { id: 'app-tab-1', meta: { appId: 'app-a' }, extra: { manifest: manifestA } }
      root = createRoot(host)
      await act(async () => {
        root.render(React.createElement(AppTab, { tab: staleTabPropA, t: (k) => k }))
      })
      assert.match(host.textContent || '', /App Alpha/)

      // Type a scalar prompt draft into App A.
      const inputA = host.querySelector('textarea, input[type="text"]')
      assert.ok(inputA, 'App A prompt input should render')
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(inputA.constructor.prototype, 'value')?.set
        setter?.call(inputA, 'scalar draft for alpha')
        inputA.dispatchEvent(new globalThis.window.Event('input', { bubbles: true }))
        inputA.dispatchEvent(new globalThis.window.Event('change', { bubbles: true }))
      })

      // Switch to App B via omnimux-app-open while props.tab.extra.manifest remains stale manifestA.
      await act(async () => {
        globalThis.window.dispatchEvent(new globalThis.window.CustomEvent('omnimux-app-open', {
          detail: { tabId: 'app-tab-1', appId: 'app-b', title: 'App Beta', manifest: manifestB },
        }))
      })
      assert.match(host.textContent || '', /App Beta/, 'App B must NOT snap back to stale extra.manifest A')
      assert.doesNotMatch(host.textContent || '', /App Alpha/)

      // Unmount and remount with meta.appId='app-b' and stale extra.manifest=manifestA.
      await act(async () => {
        root.unmount()
      })
      const staleTabPropB = { id: 'app-tab-1', meta: { appId: 'app-b' }, extra: { manifest: manifestA } }
      root = createRoot(host)
      await act(async () => {
        root.render(React.createElement(AppTab, { tab: staleTabPropB, t: (k) => k }))
      })
      assert.match(host.textContent || '', /App Beta/, 'remounted AppTab must render App B rather than stale extra.manifest A')

      // Switch back to App A and verify scalar draft restored.
      await act(async () => {
        globalThis.window.dispatchEvent(new globalThis.window.CustomEvent('omnimux-app-open', {
          detail: { tabId: 'app-tab-1', appId: 'app-a', title: 'App Alpha', manifest: manifestA },
        }))
      })
      assert.match(host.textContent || '', /App Alpha/)
      const restoredInputA = host.querySelector('textarea, input[type="text"]')
      assert.equal(restoredInputA?.value, 'scalar draft for alpha')
    } finally {
      if (root) {
        await act(async () => { root.unmount() })
      }
      host.remove()
      globalThis.document = prevDocument
      globalThis.fetch = prevFetch
      globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv
      globalThis.CustomEvent = prevCustomEvent
      globalThis.HTMLElement = prevHTMLElement
      rmSync(outDir, { recursive: true, force: true })
    }
  })
})
