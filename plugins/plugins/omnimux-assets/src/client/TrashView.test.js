import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { dshPrimitivesForTest, installPrimitiveDom } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { zh } from './locales.js'

const require = createRequire(import.meta.url)
const React = require('react')
const here = dirname(fileURLToPath(import.meta.url))

async function loadTrashView() {
  const result = await build({
    absWorkingDir: resolve(here, '..', '..'),
    entryPoints: [resolve(here, 'TrashView.jsx')],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client'],
    logLevel: 'silent',
    plugins: [dshPrimitivesForTest()],
  })
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports
}

test('TrashView lists items, handles published_app restore clientAction, and confirms purge/empty', async () => {
  const { JSDOM } = require('jsdom')
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    pretendToBeVisual: true,
    url: 'http://localhost/',
  })
  const restoreDom = installPrimitiveDom(dom.window)
  const defineGlobal = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true })
  defineGlobal('window', dom.window)
  defineGlobal('document', dom.window.document)
  defineGlobal('localStorage', dom.window.localStorage)
  defineGlobal('Event', dom.window.Event)
  defineGlobal('CustomEvent', dom.window.CustomEvent)
  defineGlobal('MouseEvent', dom.window.MouseEvent)
  defineGlobal('KeyboardEvent', dom.window.KeyboardEvent)
  globalThis.IS_REACT_ACT_ENVIRONMENT = true

  const calls = []
  let items = [
    {
      id: 'tr_app_0001',
      kind: 'published_app',
      originalId: 'app_demo',
      title: '演示应用',
      subtitle: '视频应用',
      deletedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      hasPreview: false,
    },
    {
      id: 'tr_asset_0001',
      kind: 'local_asset',
      originalId: 'ast_demo',
      title: '演示角色',
      subtitle: '测试描述',
      deletedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      hasPreview: false,
    },
  ]

  const prevFetch = globalThis.fetch
  defineGlobal('fetch', async (url, init = {}) => {
    const href = String(url)
    const method = init.method || 'GET'
    calls.push({ href, method, body: init.body ? JSON.parse(String(init.body)) : undefined })
    if (href.startsWith('/omnimux/trash?') || href === '/omnimux/trash') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          items,
          total: items.length,
          countsByKind: {
            published_app: items.filter((i) => i.kind === 'published_app').length,
            local_asset: items.filter((i) => i.kind === 'local_asset').length,
          },
          settings: { retentionDays: 30 },
        }),
      }
    }
    if (href.endsWith('/restore') && method === 'POST') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          pendingAck: true,
          clientAction: {
            type: 'restore-published-app',
            appId: 'app_demo',
            manifest: { appId: 'app_demo', metadata: { name: '演示应用' } },
          },
        }),
      }
    }
    if (href.endsWith('/ack-restore') && method === 'POST') {
      items = items.filter((i) => !href.includes(i.id))
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    if (href.startsWith('/omnimux/trash/tr_') && method === 'DELETE') {
      items = items.filter((i) => !href.includes(i.id))
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    if (href === '/omnimux/trash/empty' && method === 'POST') {
      items = []
      return { ok: true, status: 200, json: async () => ({ ok: true, purgedCount: 1 }) }
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  })

  let restoredSignal = 0
  dom.window.addEventListener('omnimux:apps-manifests-changed', () => { restoredSignal += 1 })

  const { TrashView } = await loadTrashView()
  const { createRoot } = require('react-dom/client')
  const { act } = require('react')
  const container = document.getElementById('root')
  const root = createRoot(container)
  try {
    await act(async () => {
      root.render(React.createElement(TrashView, { t: (k) => zh[k] || k }))
      await new Promise((r) => setTimeout(r, 10))
    })

    assert.equal(container.querySelectorAll('[data-trash-id]').length, 2)
    assert.ok(!container.textContent.includes('·'), 'TrashView must not contain middle dot')

    // Restore published app -> writes back to localStorage, calls ack-restore, and emits event.
    const appRow = container.querySelector('[data-trash-id="tr_app_0001"]')
    const restoreBtn = [...appRow.querySelectorAll('button')].find((b) => b.textContent.includes('还原'))
    await act(async () => {
      restoreBtn.click()
      await new Promise((r) => setTimeout(r, 10))
    })
    const stored = JSON.parse(dom.window.localStorage.getItem('omnimux_apps_manifests') || '{}')
    assert.equal(stored.app_demo?.metadata?.name, '演示应用')
    assert.equal(restoredSignal, 1)
    assert.equal(calls.some((c) => c.href === '/omnimux/trash/tr_app_0001/ack-restore' && c.method === 'POST'), true)

    // Failing localStorage write must NOT call ack-restore or display fake success notice.
    items = [
      {
        id: 'tr_app_0002',
        kind: 'published_app',
        originalId: 'app_fail',
        title: '失败应用',
        subtitle: '视频应用',
        deletedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        hasPreview: false,
      },
      ...items,
    ]
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.Event('focus'))
      root.render(React.createElement(TrashView, { t: (k) => zh[k] || k, query: '' }))
      await new Promise((r) => setTimeout(r, 10))
    })
    defineGlobal('localStorage', {
      getItem: () => '{}',
      setItem: () => { throw new Error('quota exceeded') },
    })
    try {
      const failRow = container.querySelector('[data-trash-id="tr_app_0002"]')
      assert.ok(failRow, 'second app row should render')
      const failRestoreBtn = [...failRow.querySelectorAll('button')].find((b) => b.textContent.includes('还原'))
      await act(async () => {
        failRestoreBtn.click()
        await new Promise((r) => setTimeout(r, 10))
      })
      assert.equal(calls.some((c) => c.href === '/omnimux/trash/tr_app_0002/ack-restore'), false)
      assert.match(container.textContent, /无法写入本地应用清单/)
      assert.doesNotMatch(container.textContent, /已还原「失败应用」/)
    } finally {
      defineGlobal('localStorage', dom.window.localStorage)
    }

    // Permanent delete requires confirm modal.
    const assetRow = container.querySelector('[data-trash-id="tr_asset_0001"]')
    const purgeBtn = [...assetRow.querySelectorAll('button')].find((b) => b.textContent.includes('彻底删除'))
    await act(async () => {
      purgeBtn.click()
      await new Promise((r) => setTimeout(r, 10))
    })
    const dialog = document.querySelector('[role="dialog"]')
    assert.ok(dialog, 'purge must open confirmation modal')
    const confirmBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent.trim() === '彻底删除')
    await act(async () => {
      confirmBtn.click()
      await new Promise((r) => setTimeout(r, 10))
    })
    assert.equal(calls.some((c) => c.href === '/omnimux/trash/tr_asset_0001' && c.method === 'DELETE'), true)
    assert.ok(container.querySelector('[data-trash-id="tr_app_0002"]'), 'failed app must remain in Trash')

    // Empty Trash clears the remaining failed app after confirmation.
    const emptyBtn = [...container.querySelectorAll('button')].find((b) => b.textContent.includes('清空垃圾箱'))
    await act(async () => {
      emptyBtn.click()
      await new Promise((r) => setTimeout(r, 10))
    })
    const emptyDialog = document.querySelector('[role="dialog"]')
    assert.ok(emptyDialog, 'empty must open confirmation modal')
    const confirmEmptyBtn = [...emptyDialog.querySelectorAll('button')].find((b) => b.textContent.trim() === '彻底删除')
    await act(async () => {
      confirmEmptyBtn.click()
      await new Promise((r) => setTimeout(r, 10))
    })
    assert.equal(calls.some((c) => c.href === '/omnimux/trash/empty' && c.method === 'POST'), true)
    assert.match(container.textContent, /垃圾箱是空的/)
  } finally {
    await act(async () => root.unmount())
    restoreDom()
    dom.window.close()
    delete globalThis.window
    delete globalThis.document
    delete globalThis.localStorage
    delete globalThis.Event
    delete globalThis.CustomEvent
    delete globalThis.MouseEvent
    delete globalThis.KeyboardEvent
    if (prevFetch === undefined) delete globalThis.fetch
    else defineGlobal('fetch', prevFetch)
  }
})
