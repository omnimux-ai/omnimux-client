import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { bindNativeSidebar, openAppTab } from './projectCanvas.js'
import { forgetOpenAppTab, openAppTabIdFor } from './appLibrary.js'
import {
  bindWorkbenchDeps,
  clearPendingNativeOpensForTests,
} from '../../../../omnimux/src/client/workbench/host-adapter.js'
import {
  installWorkbenchGlobal,
  resetWorkbenchForTests,
} from '../../../../omnimux/src/client/workbench.js'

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

describe('single-page AI App end-to-end flow', () => {
  it('switches App A -> App B -> App A in one tab while isolating async task completion and preserving scalar drafts only', async (t) => {
    const dom = new JSDOM('<div data-sidebar-right-session="s-1"></div>', { url: 'https://example.test/' })
    const storage = makeStorage()
    Object.defineProperty(dom.window, 'localStorage', { value: storage, configurable: true })
    const prevWindow = globalThis.window
    const prevLocalStorage = globalThis.localStorage
    globalThis.window = dom.window
    globalThis.localStorage = storage

    const openTabs = []
    const appEvents = []
    let openCount = 0
    let activeTab = null
    dom.window.addEventListener('omnimux-app-open', (ev) => appEvents.push(ev.detail))
    const sidebarRight = {
      mounted: { getSnapshot: () => 's-1', subscribe: () => () => {} },
      openTabs: { getSnapshot: () => [...openTabs], subscribe: () => () => {} },
      active: () => activeTab,
      openTab(kind, opts) {
        openCount += 1
        const tabId = `app-single-${openCount}`
        openTabs.push({ sessionId: 's-1', tabId, kind, title: opts?.params?.title })
        activeTab = { id: tabId, kind }
      },
      focus(tabId) {
        activeTab = { id: tabId, kind: 'omnimux-workflow:app' }
      },
      isExpanded: () => true,
      toggleExpanded() {},
    }
    const sidebarRightTabs = {
      get: (kind) => (kind === 'omnimux-workflow:app'
        ? { id: 'omnimux-tab:omnimux-workflow:app', kind, multiple: false }
        : undefined),
    }

    resetWorkbenchForTests(dom.window)
    clearPendingNativeOpensForTests()
    const wb = installWorkbenchGlobal(dom.window)
    bindWorkbenchDeps({ sidebarRight, sidebarRightTabs })
    const unbindWorkflow = bindNativeSidebar({ sidebarRight, sidebarRightTabs })

    const outDir = mkdtempSync(join(HERE, '.tmp-single-page-app-e2e-'))
    const outFile = join(outDir, 'appTab.mjs')
    t.after(() => {
      forgetOpenAppTab('app-single-1')
      unbindWorkflow()
      resetWorkbenchForTests(dom.window)
      clearPendingNativeOpensForTests()
      rmSync(outDir, { recursive: true, force: true })
      globalThis.window = prevWindow
      globalThis.localStorage = prevLocalStorage
    })

    const esbuild = require('esbuild')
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
      readCachedTasks,
      sanitizeScalarDraftValues,
      writeCachedTasks,
    } = await import(pathToFileURL(outFile).href)

    // Open App A and seed a running task.
    assert.equal(openAppTab({ appId: 'app-a', metadata: { name: 'App A' } }), true)
    assert.equal(openCount, 1)
    assert.equal(openTabs.length, 1)
    writeCachedTasks('app-a', [{ taskId: 'task-a-1', appId: 'app-a', status: 'running' }])

    // Switch to App B inside the same tab.
    assert.equal(openAppTab({ appId: 'app-b', metadata: { name: 'App B' } }), true)
    assert.equal(openCount, 1)
    assert.equal(openTabs.length, 1)
    assert.equal(wb.getTabOverlay('app-single-1')?.meta?.appId, 'app-b')
    assert.equal(openAppTabIdFor('app-b'), 'app-single-1')
    writeCachedTasks('app-b', [{ taskId: 'task-b-1', appId: 'app-b', status: 'running' }])

    // App A task completes while App B is active: only App A persisted cache changes.
    let visibleMutated = false
    assert.equal(patchTaskRecordForApp({
      targetAppId: 'app-a',
      currentAppId: 'app-b',
      isMounted: true,
      taskId: 'task-a-1',
      patch: { status: 'completed' },
      setVisibleTasks: () => { visibleMutated = true },
    }), true)
    assert.equal(visibleMutated, false)
    assert.equal(readCachedTasks('app-a')[0].status, 'completed')
    assert.equal(readCachedTasks('app-b')[0].status, 'running')

    // Scalar draft sanitization drops Blob/ObjectURL before retaining across switches.
    assert.deepEqual(sanitizeScalarDraftValues({
      title: 'Draft A',
      preview: 'blob:http://localhost/tmp',
      file: new Blob(['x']),
      ratio: '16:9',
    }), {
      title: 'Draft A',
      ratio: '16:9',
    })

    // Switch back to App A inside the same tab.
    assert.equal(openAppTab({ appId: 'app-a', metadata: { name: 'App A' } }), true)
    assert.equal(openCount, 1)
    assert.equal(appEvents.at(-1)?.appId, 'app-a')
  })
})
