import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { zh } from './locales.js'
import { listRecipeBatchesRequest } from './recipe-batch-helpers.js'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRequire = createRequire(join(here, '..', '..', 'package.json'))
const { JSDOM } = pluginRequire('jsdom')
const React = pluginRequire('react')
const { createRoot } = pluginRequire('react-dom/client')
const { act } = React
const esbuild = pluginRequire('esbuild')

const t = (key) => zh[key] ?? key

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  })
  const { window } = dom
  globalThis.window = window
  globalThis.document = window.document
  globalThis.sessionStorage = window.sessionStorage
  Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true, writable: true })
  globalThis.HTMLElement = window.HTMLElement
  globalThis.Element = window.Element
  globalThis.Node = window.Node
  globalThis.CustomEvent = window.CustomEvent
  globalThis.AbortController = window.AbortController
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  return dom
}

async function bundleComponent(entryPath, stubs = {}) {
  const result = await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    write: false,
    logLevel: 'silent',
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
    plugins: [
      {
        name: 'stubs',
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) => {
            if (Object.prototype.hasOwnProperty.call(stubs, args.path)) {
              return { path: args.path, namespace: 'virtual-stub' }
            }
            return null
          })
          b.onLoad({ filter: /.*/, namespace: 'virtual-stub' }, (args) => ({
            contents: stubs[args.path],
            loader: 'js',
          }))
        },
      },
    ],
  })
  const mod = { exports: {} }
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(pluginRequire, mod, mod.exports)
  return mod.exports
}

const UI_KIT_STUB = `
  const React = require('react');
  const Button = ({ children, onClick, disabled, loading, leadingIcon, className, title, 'aria-label': ariaLabel }) =>
    React.createElement('button', { type: 'button', className, title, 'aria-label': ariaLabel, disabled: Boolean(disabled || loading), onClick }, leadingIcon, children);
  const IconButton = ({ children, onClick, disabled, loading, className, title, 'aria-label': ariaLabel, 'aria-pressed': ariaPressed }) =>
    React.createElement('button', { type: 'button', className, title, 'aria-label': ariaLabel, 'aria-pressed': ariaPressed, disabled: Boolean(disabled || loading), onClick }, children);
  const InputField = ({ label, value, onChange, placeholder, disabled, maxLength, 'aria-label': ariaLabel }) =>
    React.createElement('label', null, label ? React.createElement('span', null, label) : null, React.createElement('input', { value, onChange, placeholder, disabled, maxLength, 'aria-label': ariaLabel || label }));
  const DropdownSelect = ({ value, onChange, options = [], 'aria-label': ariaLabel }) =>
    React.createElement('select', { value, 'aria-label': ariaLabel, onChange: (e) => onChange?.(e.target.value) }, options.map((o) => React.createElement('option', { key: o.value, value: o.value }, o.label)));
  const SearchField = ({ placeholder, value, onValueChange, onClear }) =>
    React.createElement('div', null, React.createElement('input', { type: 'search', placeholder, value, onChange: (e) => onValueChange?.(e.target.value) }));
  const ModalDialog = ({ open, onClose, title, children, footer, className }) =>
    open ? React.createElement('div', { role: 'dialog', className }, React.createElement('h2', null, title), children, footer) : null;
  module.exports = { Button, IconButton, InputField, DropdownSelect, SearchField, ModalDialog };
`

async function flushUi(ms = 20) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

describe('batch2-p1 omnimux-assets regressions', () => {
  const prevFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = prevFetch
  })

  it('listRecipeBatchesRequest calls recipe-batches list endpoint with limit', async () => {
    let seenUrl = ''
    const res = await listRecipeBatchesRequest('ast_recipe_9', {
      limit: 3,
      fetchImpl: async (url) => {
        seenUrl = url
        return Response.json({ batches: [{ batchId: 'b1', status: 'running' }] })
      },
    })
    assert.equal(seenUrl, '/omnimux-clip/api/recipe-batches?recipeAssetId=ast_recipe_9&limit=3')
    assert.equal(res.ok, true)
    assert.equal(res.batches.length, 1)
    assert.equal(res.batches[0].batchId, 'b1')
  })

  it('RecipeBatchModal resumes active batch on reopen and restores draft when latest is terminal', async (tCtx) => {
    const dom = installDom()
    const { RecipeBatchModal } = await bundleComponent(join(here, 'RecipeBatchModal.jsx'), {
      'dsh-ui-kit': UI_KIT_STUB,
    })
    const rootEl = document.getElementById('root')
    const root = createRoot(rootEl)
    tCtx.after(() => {
      act(() => { root.unmount() })
      dom.window.close()
    })

    // 1. Active batch -> automatically opens queue view.
    globalThis.fetch = async (url) => {
      if (String(url).startsWith('/omnimux-clip/api/recipe-batches?')) {
        return Response.json({
          batches: [{
            batchId: 'batch_active_1',
            recipeAssetId: 'ast_r1',
            status: 'running',
            counts: { total: 1, queued: 0, running: 1, done: 0, failed: 0, canceled: 0 },
            items: [{ productId: 'prd_1', productName: 'Essence Serum', status: 'running' }],
          }],
        })
      }
      if (url === '/omnimux/products/state') {
        return Response.json({ products: [{ id: 'prd_1', name: 'Essence Serum', media_count: 1 }] })
      }
      return Response.json({ batchId: 'batch_active_1', status: 'done', counts: { total: 1, queued: 0, running: 0, done: 1, failed: 0, canceled: 0 }, items: [] })
    }
    await act(async () => {
      root.render(React.createElement(RecipeBatchModal, {
        asset: { id: 'ast_r1', name: 'Recipe A', type: 'knowledge', tags: ['复刻配方'] },
        t,
        pollIntervalMs: 5000,
        onClose: () => {},
      }))
    })
    await flushUi(30)
    assert.ok(rootEl.querySelector('[data-step="queue"]'), 'active batch should auto-enter queue step')
    assert.ok(rootEl.textContent.includes('Essence Serum'))

    // 2. Terminal batch -> stays on select, restores draft, and offers quick view button.
    window.sessionStorage.setItem('omnimux-assets:recipe-batch-draft:ast_r2', JSON.stringify({
      selectedIds: ['prd_2'],
      projectNamePrefix: 'Spring',
    }))
    globalThis.fetch = async (url) => {
      if (String(url).startsWith('/omnimux-clip/api/recipe-batches?')) {
        return Response.json({
          batches: [{
            batchId: 'batch_done_2',
            recipeAssetId: 'ast_r2',
            status: 'done',
            counts: { total: 1, queued: 0, running: 0, done: 1, failed: 0, canceled: 0 },
            items: [{ productId: 'prd_2', productName: 'Hand Cream', status: 'done', projectId: 'clip_2' }],
          }],
        })
      }
      if (url === '/omnimux/products/state') {
        return Response.json({ products: [{ id: 'prd_2', name: 'Hand Cream', media_count: 1 }] })
      }
      throw new Error(`unexpected fetch ${url}`)
    }
    await act(async () => {
      root.render(React.createElement(RecipeBatchModal, {
        key: 'r2',
        asset: { id: 'ast_r2', name: 'Recipe B', type: 'knowledge', tags: ['复刻配方'] },
        t,
        onClose: () => {},
      }))
    })
    await flushUi(30)
    assert.ok(rootEl.querySelector('[data-step="select"]'), 'terminal batch keeps select step open')
    const checkbox = rootEl.querySelector('input[type="checkbox"]')
    assert.equal(checkbox?.checked, true, 'draft selectedIds should restore')
    assert.ok(rootEl.textContent.includes(zh['recipeBatch.viewLatestBatch']))
  })

  it('AssetHubPanel routes products action to product creation and shows optimistic pending upload card', async (tCtx) => {
    const dom = installDom()
    const openedWb = []
    const dispatchedIntents = []
    const pickCalls = []
    let resolveUpload
    let currentTab = 'products'
    let snapshot = {
      activeTab: currentTab,
      secondaryFilters: { products: '全部', assets: '全部' },
      searchQuery: '',
    }
    const listeners = new Set()
    const fakeNavStore = {
      subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
      getSnapshot: () => snapshot,
      setActiveTab: (tab) => {
        currentTab = tab
        snapshot = { ...snapshot, activeTab: currentTab }
        for (const fn of listeners) fn()
      },
      setSecondaryFilter: () => {},
      setSearchQuery: () => {},
      setIsFullscreen: () => {},
    }
    window.addEventListener('omnimux-products:open', (ev) => dispatchedIntents.push(ev.detail))
    const { AssetHubPanel } = await bundleComponent(join(here, '../asset-hub/AssetHubPanel.jsx'), {
      'dsh-ui-kit/native-file-picker': `
        module.exports = {
          requestFilePicker: async (_opts, fallback) => typeof fallback === 'function' ? fallback() : { ok: true, status: 200, body: { paths: ['/mock/hero.png'] } },
        };
      `,
      '@omnimux/client-shared/asset-hub-store': `
        module.exports = {
          ASSET_HUB_I18N_SPEC: {
            primaryTabs: {},
            actions: { upload: '上传', addProduct: '添加商品', retry: '重试', clearSearch: '清除搜索' },
            actionsEn: { upload: 'Upload', addProduct: 'Add Product', retry: 'Retry', clearSearch: 'Clear' },
            empty: { assets: '暂无资产', products: '暂无商品', search: '无结果', error: '失败' },
            searchPlaceholder: '搜索',
            searchPlaceholderEn: 'Search',
          },
          getGlobalAssetHubNavStore: () => globalThis.__testNavStore,
        };
      `,
      '@omnimux/client-shared/asset-hub-data': `
        module.exports = {
          loadAssetHubData: async () => [],
          filterAssetHubItems: (items) => items,
          adaptCardToAttachmentPayload: () => ({ entityId: 'x' }),
        };
      `,
      '@omnimux/client-shared/attachments-store': `
        const EMPTY = [];
        module.exports = {
          getGlobalAttachmentStore: () => ({
            getActiveSessionId: () => 's1',
            subscribe: () => () => {},
            getSnapshot: () => EMPTY,
            addAttachment: () => ({ ok: true }),
            removeAttachment: () => {},
          }),
        };
      `,
      '@omnimux/client-shared/library-prompt': `
        module.exports = {
          COMPOSER_DRAFT_CHANGED_EVENT: 'draft',
          LIBRARY_STAGE_PROMPT_EVENT: 'prompt',
          draftContainsLibraryPrompt: () => false,
          mergeLibraryPrompt: (a) => a,
          promptForCard: () => '',
          removeLibraryPrompt: (a) => a,
          resolveAttachmentAutoPrompt: () => '',
        };
      `,
      '@omnimux/client-shared/skill-event': `
        module.exports = {
          publishActiveSkill: () => {},
          readActiveSkill: () => null,
          requestSkillAttach: () => {},
          subscribeSkillChanged: () => () => {},
        };
      `,
      '@omnimux/client-shared/picker-cards/asset-card': 'module.exports = { ensureAssetCardStyles: () => {} }',
      '@omnimux/client-shared/picker-cards/product-card': 'module.exports = { ensureProductCardStyles: () => {} }',
      '@omnimux/client-shared/picker-cards/inspiration-card': 'module.exports = { ensureInspirationCardStyles: () => {} }',
      '@omnimux/client-shared/library-flow': `
        const React = require('react');
        module.exports = {
          ensureLibraryFlowStyles: () => {},
          UnifiedLibraryGrid: ({ items, renderItem }) => React.createElement('div', { 'data-grid': 'true' },
            items.map((item) => React.createElement('div', { key: item.id }, renderItem ? renderItem(item, false) : item.title))),
        };
      `,
      '@omnimux/client-shared/library-flow/card': `
        const React = require('react');
        module.exports = {
          UniversalLibraryCard: ({ card }) => React.createElement('div', { 'data-card-id': card.id }, card.title),
        };
      `,
      '@omnimux/client-shared/asset-hub-tabs/sub': 'module.exports = { SharedSubTabs: () => null }',
      '@omnimux/client-shared/asset-hub-tabs/icons': 'module.exports = { SearchIcon: () => null, UploadIcon: () => null, PlusIcon: () => null }',
      './AssetHubHeader.jsx': 'module.exports = { AssetHubHeader: () => null }',
    })
    globalThis.__testNavStore = fakeNavStore
    const rootEl = document.getElementById('root')
    const root = createRoot(rootEl)
    tCtx.after(() => {
      delete globalThis.__testNavStore
      act(() => { root.unmount() })
      dom.window.close()
    })

    const fetchImpl = async (url) => {
      if (url === '/omnimux/assets/pick') {
        pickCalls.push(url)
        return Response.json({ paths: ['/mock/hero.png'] })
      }
      if (url === '/omnimux/assets/library') {
        return new Promise((resolve) => { resolveUpload = resolve })
      }
      return Response.json({})
    }

    await act(async () => {
      root.render(React.createElement(AssetHubPanel, {
        workbench: { open: (payload) => openedWb.push(payload) },
        fetchImpl,
      }))
    })
    await flushUi(20)

    // Click primary action on `products` tab -> must route to product creation, never asset pick.
    const productActionBtn = rootEl.querySelector('.omx-hub-toolbar__action')
    assert.ok(productActionBtn)
    await act(async () => { productActionBtn.click() })
    await flushUi(10)
    assert.equal(pickCalls.length, 0)
    assert.equal(openedWb.length, 1)
    assert.equal(openedWb[0].tabId, 'omnimux-assets:library')
    assert.equal(openedWb[0].meta.filterType, 'product')
    assert.deepEqual(window.__omnimuxProductsIntent, { mode: 'create', kind: 'physical' })
    assert.deepEqual(dispatchedIntents, [{ mode: 'create', kind: 'physical' }])

    // Switch to `assets` tab -> upload creates pending card and disables toolbar action until settled.
    await act(async () => { fakeNavStore.setActiveTab('assets') })
    await flushUi(20)
    const uploadBtn = rootEl.querySelector('.omx-hub-toolbar__action')
    await act(async () => { uploadBtn.click() })
    await flushUi(20)
    assert.equal(uploadBtn.disabled, true, 'toolbar upload button should be disabled while uploading')
    assert.ok(rootEl.querySelector('[data-pending="true"]'), 'optimistic pending card must render')
    assert.equal(typeof resolveUpload, 'function')

    await act(async () => {
      resolveUpload(Response.json({ asset: { id: 'ast_uploaded_1' } }))
    })
    await flushUi(25)
    assert.equal(rootEl.querySelector('[data-pending="true"]'), null, 'pending card clears after settle')
    assert.equal(uploadBtn.disabled, false, 'toolbar upload button re-enables after settle')
  })

  it('AssetDetail stays open and displays role=alert error when save fails', async (tCtx) => {
    const dom = installDom()
    const { AssetDetail } = await bundleComponent(join(here, 'AssetDetail.jsx'), {
      'dsh-ui-kit': UI_KIT_STUB,
    })
    const feedSrc = readFileSync(join(here, 'use-assets-feed.js'), 'utf8')
    const stageSrc = readFileSync(join(here, 'AssetsStage.jsx'), 'utf8')

    // Verify AssetsStage only closes AssetDetail when handleSaveDetail returns true and forwards formError.
    assert.match(stageSrc, /const ok = await feed\.handleSaveDetail\(patch\)\s*\n\s*if \(ok\) onCloseDetailModal\?\.\(\)/)
    assert.match(stageSrc, /error=\{feed\.formError\}/)
    assert.match(feedSrc, /async function executeMutation[\s\S]*?return false[\s\S]*?return true/)

    // Verify AssetDetail renders role="alert" inside modal body when error is passed.
    const rootEl = document.getElementById('root')
    const root = createRoot(rootEl)
    tCtx.after(() => {
      act(() => { root.unmount() })
      dom.window.close()
    })
    let closedCount = 0
    await act(async () => {
      root.render(React.createElement(AssetDetail, {
        t,
        asset: { id: 'a1', name: 'Hero', type: 'character', description: 'desc' },
        busy: false,
        error: '已有同名资产，请使用其他名称。',
        onClose: () => { closedCount += 1 },
        onSave: async () => false,
      }))
    })
    const alertEl = rootEl.querySelector('[role="alert"]')
    assert.ok(alertEl, 'role="alert" error must render inside AssetDetail modal')
    assert.ok(alertEl.textContent.includes('已有同名资产'))
    assert.equal(closedCount, 0)
  })

  it('useCloudSave cancel aborts in-flight save silently without error toast and CloudAssetCard exposes cancel', async () => {
    const cardSrc = readFileSync(join(here, 'CloudAssetCard.jsx'), 'utf8')
    const modalSrc = readFileSync(join(here, 'AssetPreviewModal.jsx'), 'utf8')
    assert.match(cardSrc, /onCancelSave/)
    assert.match(cardSrc, /cloud\.save\.cancel/)
    assert.match(modalSrc, /onCancelSave/)
    assert.match(modalSrc, /cloud\.save\.cancel/)

    const dom = installDom()
    const { useCloudSave } = await bundleComponent(join(here, 'use-cloud-save.js'), {
      './cloud-save.js': `
        module.exports = {
          saveCloudAssetToLocal: (asset, io) => new Promise((resolve) => {
            io.onProgress?.({ loaded: 50, total: 100, percent: 50 });
            io.signal?.addEventListener('abort', () => resolve({ ok: false, aborted: true, error: 'aborted' }), { once: true });
          }),
        };
      `,
    })
    let latest
    function Harness() {
      latest = useCloudSave({ t })
      return null
    }
    const rootEl = document.getElementById('root')
    const root = createRoot(rootEl)
    await act(async () => { root.render(React.createElement(Harness)) })
    let savePromise
    await act(async () => {
      savePromise = latest.save({ id: 'cloud-1', name: 'Item 1' })
    })
    await flushUi(10)
    assert.equal(latest.savingIds.has('cloud-1'), true)
    assert.equal(latest.progressByKey['cloud-1']?.percent, 50)
    await act(async () => { latest.cancel({ id: 'cloud-1' }) })
    const ok = await savePromise
    await flushUi(10)
    assert.equal(ok, false)
    assert.equal(latest.savingIds.has('cloud-1'), false)
    assert.equal(latest.savedIds.has('cloud-1'), false)
    assert.equal(latest.toast, null, 'abort must not show an error toast')
    act(() => { root.unmount() })
    dom.window.close()
  })

  it('useCloudSave keeps in-flight save alive across unmount and remount until completion', async () => {
    const dom = installDom()
    let resolveDeferred
    let capturedSignal
    const { useCloudSave, resetCloudSaveStoreForTests } = await bundleComponent(join(here, 'use-cloud-save.js'), {
      './cloud-save.js': `
        module.exports = {
          saveCloudAssetToLocal: (asset, io) => {
            globalThis.__capturedBgSaveSignal = io.signal;
            return new Promise((resolve) => {
              globalThis.__resolveBgSave = resolve;
              io.onProgress?.({ loaded: 25, total: 100, percent: 25 });
            });
          },
        };
      `,
    })
    resetCloudSaveStoreForTests()
    let latest
    function Harness() {
      latest = useCloudSave({ t })
      return null
    }
    const rootEl = document.getElementById('root')
    let root = createRoot(rootEl)
    await act(async () => { root.render(React.createElement(Harness)) })
    let savePromise
    await act(async () => {
      savePromise = latest.save({ id: 'cloud-bg-1', name: 'Background Item' })
    })
    await flushUi(10)
    capturedSignal = globalThis.__capturedBgSaveSignal
    resolveDeferred = globalThis.__resolveBgSave
    assert.equal(capturedSignal?.aborted, false)
    assert.equal(latest.savingIds.has('cloud-bg-1'), true)

    // Unmount simulates keepMounted: false tab switch away; save MUST continue.
    await act(async () => { root.unmount() })
    assert.equal(capturedSignal?.aborted, false, 'unmount must not abort in-flight cloud save')

    // Resolve while unmounted.
    resolveDeferred({ ok: true, asset: { id: 'local-bg-1', name: 'Background Item', type: 'image' } })
    const ok = await savePromise
    assert.equal(ok, true)

    // Remount simulates switching back; saved state must be visible immediately.
    root = createRoot(rootEl)
    await act(async () => { root.render(React.createElement(Harness)) })
    await flushUi(10)
    assert.equal(latest.savingIds.has('cloud-bg-1'), false)
    assert.equal(latest.savedIds.has('cloud-bg-1'), true)

    act(() => { root.unmount() })
    resetCloudSaveStoreForTests()
    delete globalThis.__capturedBgSaveSignal
    delete globalThis.__resolveBgSave
    dom.window.close()
  })
})
