/**
 * NOTE (Phase 1, #541): Embedded AccountsSidebar was retired from omnimux-publish in favor of the
 * single entry (`omnimux-accounts:library`). Full disconnect confirmation, synchronous lock, retry,
 * and StrictMode coverage now lives in `omnimux-accounts/src/client/accounts-section-disconnect.test.js`.
 * These declarations verify PublishStage / AccountPanel handoff behavior & unmount safety cleanly.
 */
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

const hereDir = dirname(fileURLToPath(import.meta.url))
const mocksUrl = new URL('./AccountsSidebar.disconnect.test-mocks.jsx', import.meta.url)
const bundlePath = join(tmpdir(), `publish-account-handoff-${process.pid}-${Date.now()}.mjs`)
const bundleUrl = pathToFileURL(bundlePath)

let PublishStage
let AccountPanel
try {
  await build({
    stdin: {
      contents: "export { PublishStage } from './PublishStage.jsx'\nexport { AccountPanel } from './AccountPanel.jsx'\n",
      resolveDir: hereDir,
      loader: 'js',
    },
    outfile: bundlePath,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    plugins: [{
      name: 'stage-and-panel-mocks',
      setup(buildContext) {
        buildContext.onResolve({ filter: /^(react|react\/jsx-runtime|react-dom|react-dom\/client)$/ }, (args) => ({
          path: import.meta.resolve(args.path),
          external: true,
        }))
        buildContext.onResolve({ filter: /^(dsh-ui-kit|@deepseek-ai\/dsh-client-ui-primitives)$/ }, (args) => (
          args.importer.endsWith('AccountPanel.jsx')
            ? { path: fileURLToPath(mocksUrl) }
            : { path: 'stub-uikit', namespace: 'stub' }
        ))
        buildContext.onResolve({ filter: /\.\/styles\.js$/ }, () => ({ path: 'stub-styles', namespace: 'stub' }))
        buildContext.onResolve({ filter: /\.\/usePublishFeed\.js$/ }, () => ({ path: 'stub-feed', namespace: 'stub' }))
        buildContext.onResolve({ filter: /\.\/views\/PublishControlBar\.jsx$/ }, () => ({ path: 'stub-ctrl', namespace: 'stub' }))
        buildContext.onResolve({ filter: /\.\/views\/PublishViewport\.jsx$/ }, () => ({ path: 'stub-vp', namespace: 'stub' }))
        buildContext.onResolve({ filter: /\.\.\/Composer\/index\.jsx$/ }, () => ({ path: 'stub-composer', namespace: 'stub' }))
        buildContext.onResolve({ filter: /\.\.\/RecordDetail\.jsx$/ }, () => ({ path: 'stub-detail', namespace: 'stub' }))
        buildContext.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => {
          if (path === 'stub-uikit') {
            return {
              contents: `export function Divider() { return null }
                export function PageHeader({ title }) { return <h1>{title}</h1> }
                export function Button({ children, leadingIcon, ...props }) { return <button type="button" {...props}>{leadingIcon}{children}</button> }
                export function ConfirmModal({ open, title, onConfirm, onClose }) { return open ? <div role="dialog">{title}<button onClick={onConfirm}>confirm</button><button onClick={onClose}>cancel</button></div> : null }
                export function IconPlusOutline16() { return null }
                export function IconDownloadOutline16() { return null }`,
              loader: 'jsx',
            }
          }
          if (path === 'stub-styles') return { contents: 'export function injectPublishStyles() {}', loader: 'js' }
          if (path === 'stub-feed') {
            return {
              contents: 'export function usePublishFeed() { return { tab: "all", counts: {}, searchQuery: "", sortOption: "recent", typeFilter: "", filteredRecords: [], selectedIds: new Set(), isBatchMode: false, toastMsg: "", detailTick: 0, pendingDelete: null, busyDelete: false, loadList() {}, startTracking() {}, setIsBatchMode() {}, setTab() {}, setSearchQuery() {}, setSortOption() {}, setTypeFilter() {}, setPendingDelete() {}, confirmDelete() {}, handleToggleAll() {}, handleBatchRetry() {}, handleBatchDeleteDrafts() {}, handleExport() {}, handleToggleSelect() {}, handleSingleRetry() {} } }',
              loader: 'js',
            }
          }
          if (path === 'stub-ctrl') return { contents: 'export function PublishControlBar() { return <div data-testid="control-bar" /> }', loader: 'jsx' }
          if (path === 'stub-vp') return { contents: 'export function PublishViewport() { return <div data-testid="publish-viewport" /> }', loader: 'jsx' }
          if (path === 'stub-composer') return { contents: 'export function Composer({ onManageAccounts }) { return <button onClick={onManageAccounts}>manage-accounts</button> }', loader: 'jsx' }
          return { contents: 'export function RecordDetail() { return null }', loader: 'jsx' }
        })
      },
    }],
    logLevel: 'silent',
  })
  ;({ PublishStage, AccountPanel } = await import(`${bundleUrl.href}?test=${Date.now()}`))
} finally {
  await rm(bundlePath, { force: true })
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function setupDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' })
  const previous = {}
  for (const key of ['window', 'document', 'Node', 'HTMLElement', 'getComputedStyle', 'MutationObserver']) {
    previous[key] = globalThis[key]
    globalThis[key] = dom.window[key]
  }
  return {
    container: dom.window.document.getElementById('root'),
    dom,
    restore() {
      for (const [key, value] of Object.entries(previous)) globalThis[key] = value
      dom.window.close()
    },
  }
}

async function flush() {
  await act(async () => { await Promise.resolve() })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

function response(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

function buttonByText(container, text) {
  return [...container.ownerDocument.querySelectorAll('button')].find((button) => button.textContent?.trim() === text)
}

describe('PublishStage & AccountPanel account handoff interaction', () => {
  it('redirects PublishStage manage-accounts CTA to omnimux-accounts:library without DELETE', async () => {
    const { container, dom, restore } = setupDom()
    const workbenchCalls = []
    const httpCalls = []
    const originalFetch = globalThis.fetch
    dom.window.__omnimuxWorkbench = { open(args) { workbenchCalls.push(args) } }
    globalThis.fetch = async (path, init = {}) => {
      httpCalls.push({ path: String(path), method: init.method ?? 'GET' })
      return response({ accounts: [] })
    }
    const root = createRoot(container)
    try {
      await act(async () => { root.render(React.createElement(PublishStage, { t: (k) => k })) })
      await flush()
      assert.equal(container.querySelector('.omnimux-publish-stage-switch'), null)
      const manageBtn = buttonByText(container, 'action.manageAccounts')
      assert.ok(manageBtn)
      await act(async () => { manageBtn.click() })
      assert.deepEqual(workbenchCalls, [{ tabId: 'omnimux-accounts:library' }])
      assert.equal(httpCalls.filter((c) => c.method === 'DELETE').length, 0)
    } finally {
      await act(async () => { root.unmount() })
      globalThis.fetch = originalFetch
      restore()
    }
  })

  it('triggers AccountPanel onManageAccounts callback from empty add button', async () => {
    const { container, restore } = setupDom()
    const originalFetch = globalThis.fetch
    let managedCalls = 0
    globalThis.fetch = async () => response({ accounts: [] })
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(AccountPanel, {
          t: (k) => k,
          selectedIds: [],
          onManageAccounts: () => { managedCalls += 1 },
          onChange() {},
        }))
      })
      await flush()
      const addBtn = buttonByText(container, 'acct.add')
      assert.ok(addBtn)
      await act(async () => { addBtn.click() })
      assert.equal(managedCalls, 1)
    } finally {
      await act(async () => { root.unmount() })
      globalThis.fetch = originalFetch
      restore()
    }
  })

  it('handles repeated manage-accounts handoff cleanly under StrictMode', async () => {
    const { container, dom, restore } = setupDom()
    const workbenchCalls = []
    const originalFetch = globalThis.fetch
    dom.window.__omnimuxWorkbench = { open(args) { workbenchCalls.push(args) } }
    globalThis.fetch = async () => response({ accounts: [] })
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(React.StrictMode, null, React.createElement(PublishStage, { t: (k) => k })))
      })
      await flush()
      const manageBtn = buttonByText(container, 'action.manageAccounts')
      assert.ok(manageBtn)
      await act(async () => { manageBtn.click() })
      await act(async () => { manageBtn.click() })
      assert.deepEqual(workbenchCalls, [
        { tabId: 'omnimux-accounts:library' },
        { tabId: 'omnimux-accounts:library' },
      ])
    } finally {
      await act(async () => { root.unmount() })
      globalThis.fetch = originalFetch
      restore()
    }
  })

  it('does not update state when a late AccountPanel fetch resolves after unmount', async () => {
    const { container, restore } = setupDom()
    const originalFetch = globalThis.fetch
    const originalError = console.error
    const pending = deferred()
    const errors = []
    globalThis.fetch = async () => pending.promise
    console.error = (...args) => { errors.push(args.join(' ')) }
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(AccountPanel, { t: (k) => k, selectedIds: [], onChange() {} }))
      })
      await act(async () => { root.unmount() })
      pending.resolve(response({ accounts: [{ id: 'late-id', platform: 'tiktok', provider: 'tiktok_direct', display_name: 'Twin' }] }))
      await flush()
      assert.equal(errors.some((line) => /unmounted component|state update/i.test(line)), false)
    } finally {
      console.error = originalError
      globalThis.fetch = originalFetch
      restore()
    }
  })
})
