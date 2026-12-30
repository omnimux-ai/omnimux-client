import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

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

describe('AppTab unmount and remount recovery (keepMounted: false)', () => {
  it('preserves scalar form drafts and persisted task records while revoking object URLs on unmount', async () => {
    const dom = new JSDOM('<div data-sidebar-right-session="s-1"></div>', { url: 'https://example.test/' })
    const storage = makeStorage()
    Object.defineProperty(dom.window, 'localStorage', { value: storage, configurable: true })

    const prevWindow = globalThis.window
    const prevDocument = globalThis.document
    const prevLocalStorage = globalThis.localStorage
    const prevFetch = globalThis.fetch
    const prevURL = globalThis.URL
    const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    const prevCustomEvent = globalThis.CustomEvent
    const prevHTMLElement = globalThis.HTMLElement

    const revokedUrls = []
    let urlCounter = 0
    class MockURL extends prevURL {
      static createObjectURL() {
        urlCounter += 1
        return `blob:https://example.test/mock-${urlCounter}`
      }
      static revokeObjectURL(url) {
        revokedUrls.push(String(url))
      }
    }

    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.localStorage = storage
    globalThis.URL = MockURL
    globalThis.CustomEvent = dom.window.CustomEvent
    globalThis.HTMLElement = dom.window.HTMLElement
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ models: [] }) })

    const React = require('react')
    const { createRoot } = require('react-dom/client')
    const { act } = React
    const esbuild = require('esbuild')
    const outDir = mkdtempSync(join(HERE, '.tmp-apptab-unmount-e2e-'))
    const outFile = join(outDir, 'appTab.mjs')

    const manifest = {
      appId: 'app-remount-check',
      version: '1.0.0',
      metadata: { name: 'Remount App', category: 'image' },
      formSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', title: 'Prompt' },
          refImage: { type: 'string', title: 'Reference Image', format: 'uri' },
        },
        required: [],
      },
      fieldMappings: {
        refImage: { widget: 'image-upload' },
      },
    }

    const host = dom.window.document.createElement('div')
    dom.window.document.body.appendChild(host)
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
      })
      const { AppTab, clearAppFormDraftCacheForTests, writeCachedTasks } = await import(pathToFileURL(outFile).href)
      clearAppFormDraftCacheForTests()

      writeCachedTasks('app-remount-check', [
        {
          taskId: 'task-persisted-1',
          appId: 'app-remount-check',
          status: 'completed',
          createdAt: '2026-12-30T10:00:00.000Z',
          updatedAt: '2026-12-30T10:00:05.000Z',
          outputs: { mediaUrl: 'https://example.test/out.png' },
        },
      ])

      const tabProp = { id: 'app-remount-tab-1', meta: { appId: 'app-remount-check' }, extra: { manifest } }
      root = createRoot(host)
      await act(async () => {
        root.render(React.createElement(AppTab, { tab: tabProp, t: (k) => k }))
      })
      assert.match(host.textContent || '', /Remount App/)
      assert.match(host.textContent || '', /任务记录 \(1\)/)

      const promptInput = host.querySelector('textarea, input[type="text"]')
      assert.ok(promptInput, 'prompt input must exist')
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(promptInput.constructor.prototype, 'value')?.set
        setter?.call(promptInput, 'survives hidden unmount')
        promptInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        promptInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      })

      // Trigger file input upload to ensure Object URLs are created and revoked on unmount.
      const fileInput = host.querySelector('input[type="file"]')
      if (fileInput) {
        await act(async () => {
          const fakeFile = new dom.window.File(['img'], 'sample.png', { type: 'image/png' })
          Object.defineProperty(fileInput, 'files', { value: [fakeFile], configurable: true })
          fileInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
        })
      }

      // Unmount (simulating keepMounted: false tab switch away).
      await act(async () => {
        root.unmount()
      })
      root = null
      if (urlCounter > 0) {
        assert.ok(revokedUrls.length >= urlCounter, 'all created object URLs must be revoked on unmount')
      }

      // Remount same tabId (simulating switching back).
      root = createRoot(host)
      await act(async () => {
        root.render(React.createElement(AppTab, { tab: tabProp, t: (k) => k }))
      })
      assert.match(host.textContent || '', /Remount App/)
      assert.match(host.textContent || '', /任务记录 \(1\)/)
      const restoredPrompt = host.querySelector('textarea, input[type="text"]')
      assert.equal(restoredPrompt?.value, 'survives hidden unmount')
    } finally {
      if (root) {
        await act(async () => { root.unmount() })
      }
      host.remove()
      globalThis.window = prevWindow
      globalThis.document = prevDocument
      globalThis.localStorage = prevLocalStorage
      globalThis.fetch = prevFetch
      globalThis.URL = prevURL
      globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv
      globalThis.CustomEvent = prevCustomEvent
      globalThis.HTMLElement = prevHTMLElement
      rmSync(outDir, { recursive: true, force: true })
    }
  })
})
