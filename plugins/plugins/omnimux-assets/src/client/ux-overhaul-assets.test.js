import assert from 'node:assert/strict'
import fc from 'fast-check'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { en, zh } from './locales.js'
import { ASSETS_CSS } from './styles.js'
import { GENERATION_SOURCES, GENERATION_TYPES } from './generations-helpers.js'
import { normalizeName, sanitizePromotedAssetName } from '../library.js'

const here = dirname(fileURLToPath(import.meta.url))
const nodeRequire = createRequire(import.meta.url)
const read = (relPath) => readFileSync(join(here, relPath), 'utf8')

function kitStubCode() {
  return `
    const React = require('react')
    const make = (name) => (props) => React.createElement('div', { 'data-kit': name }, props?.children)
    export const Badge = (props) => React.createElement('span', { 'data-kit': 'Badge', className: props?.className }, props?.children)
    export const Button = ({ children, leadingIcon, loading, disabled, onClick, className, title, ...rest }) =>
      React.createElement('button', {
        type: 'button',
        disabled: Boolean(disabled || loading),
        onClick,
        className,
        title,
        'aria-label': rest['aria-label'],
        'aria-pressed': rest['aria-pressed'],
        'data-variant': rest.variant,
      }, leadingIcon, children)
    export const IconButton = ({ children, disabled, onClick, className, title, ...rest }) =>
      React.createElement('button', {
        type: 'button',
        disabled: Boolean(disabled),
        onClick,
        className,
        title,
        'aria-label': rest['aria-label'],
      }, children)
    export const ConfirmModal = ({ open, title, message, confirmLabel, cancelLabel, onConfirm, onClose }) => open
      ? React.createElement('div', { 'data-kit': 'ConfirmModal', role: 'dialog' },
          React.createElement('h3', { 'data-confirm-title': '' }, title),
          React.createElement('p', { 'data-confirm-message': '' }, message),
          React.createElement('button', { type: 'button', 'data-confirm-cancel': '', onClick: onClose }, cancelLabel),
          React.createElement('button', { type: 'button', 'data-confirm-ok': '', onClick: onConfirm }, confirmLabel))
      : null
    export const Divider = () => React.createElement('hr')
    export const DropdownSelect = ({ value, options, onChange, disabled, ...rest }) =>
      React.createElement('select', {
        value,
        disabled,
        'aria-label': rest['aria-label'],
        onChange: (e) => onChange?.(e.target.value),
      }, (options || []).map((o) => React.createElement('option', { key: o.value, value: o.value }, o.label)))
    export const EmptyState = ({ title, description }) =>
      React.createElement('div', { 'data-kit': 'EmptyState' },
        React.createElement('h3', null, title),
        React.createElement('p', null, description))
    export const FilterBar = ({ filters, tools, children, className }) =>
      React.createElement('div', { 'data-kit': 'FilterBar', className }, filters, tools, children)
    export const InputField = React.forwardRef(({ label, value, placeholder, disabled, onChange, className }, ref) =>
      React.createElement('label', null, label, React.createElement('input', { ref, value, placeholder, disabled, onChange, className })))
    export const ModalDialog = ({ open, title, footer, children, onClose }) => open
      ? React.createElement('div', { 'data-kit': 'ModalDialog', role: 'dialog', 'aria-label': title },
          React.createElement('div', { className: 'body' }, children),
          React.createElement('div', { className: 'footer' }, footer))
      : null
    export const PageHeader = ({ title, subtitle }) => React.createElement('header', null, title, subtitle)
    export const SearchField = make('SearchField')
    export const Tabs = ({ items = [], activeId, onChange }) =>
      React.createElement('div', { 'data-kit': 'Tabs', role: 'tablist' }, (items || []).map((item) =>
        React.createElement('button', {
          key: item.id,
          type: 'button',
          role: 'tab',
          'aria-selected': String(item.id === activeId),
          'data-tab-id': item.id,
          onClick: () => onChange?.(item.id),
        }, item.label)))
    export const CardGrid = make('CardGrid')
    export const MediaCard = make('MediaCard')
    export const focusFirstDescendant = () => {}
    export const trapFocus = () => () => {}
  `
}

async function loadBundledClientModule(entrySpec, extraStubs = {}) {
  const entryOptions = typeof entrySpec === 'string'
    ? { entryPoints: [join(here, entrySpec)] }
    : { stdin: { contents: entrySpec.stdin, resolveDir: here, loader: 'js' } }
  const result = await build({
    ...entryOptions,
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
    plugins: [{
      name: 'ux-assets-test-stubs',
      setup(b) {
        b.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: 'dsh-ui-kit', namespace: 'stub' }))
        b.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'dsh-ui-primitives', namespace: 'stub' }))
        for (const [id] of Object.entries(extraStubs)) {
          const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          b.onResolve({ filter: new RegExp(`(?:^|/)${escaped}$`) }, () => ({ path: id, namespace: 'stub' }))
        }
        b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
          if (args.path === 'dsh-ui-kit') return { contents: kitStubCode(), loader: 'jsx' }
          if (args.path === 'dsh-ui-primitives') return { contents: 'export const Menu = () => null', loader: 'jsx' }
          if (extraStubs[args.path]) return { contents: extraStubs[args.path], loader: 'jsx' }
          return undefined
        })
      },
    }],
  })
  const mod = { exports: {} }
  const fn = new Function('exports', 'require', 'module', result.outputFiles[0].text)
  fn(mod.exports, (id) => nodeRequire(id), mod)
  return mod.exports
}

function loadRemovalStage() {
  return loadBundledClientModule('AssetsStage.jsx', {
    './icons.jsx': 'export const ChatIcon = () => null; export const DotsIcon = () => null; export const GridIcon = () => null; export const ListIcon = () => null; export const PlusIcon = () => null',
    './AddAssetDialog.jsx': 'export const AddAssetDialog = () => null; export const ASSET_TYPE_KEYS = ["character"]',
    './AssetBrowse.jsx': 'export const AssetBrowse = () => null',
    './AssetGrid.jsx': 'export const AssetGrid = () => null',
    './AssetDetail.jsx': 'export const AssetDetail = () => null',
    './AssetPreviewModal.jsx': 'export const AssetPreviewModal = () => null',
    './asset-routing.js': 'export const isEditableTextPreview = () => false',
    './recipe-batch-helpers.js': 'export const isRecipeAsset = () => false',
    './RecipeBatchModal.jsx': 'export const RecipeBatchModal = () => null',
    './text-editor/AssetTextEditorModal.jsx': 'export const AssetTextEditorModal = () => null',
    './CloudAssetsView.jsx': 'export const CloudAssetsView = () => null',
    './cloud-preview.js': 'export const cloudAssetToPreviewItem = () => null',
    './use-cloud-save.js': 'export const useCloudSave = () => ({ savedIds: new Set(), savingIds: new Set(), notice: "", save: () => {} })',
    './feed-helpers.js': 'export const computeEmptyState = () => ({ title: "", description: "" })',
    './add-to-chat.js': 'export const addAssetToConversation = () => {}',
    './api.js': 'export const revealAssetEntry = () => {}; export const listTrash = async () => ({ ok: true, body: { items: [], countsByKind: {}, total: 0, settings: { retentionDays: 30 } } }); export const getTrashSettings = async () => ({ ok: true, body: { settings: { retentionDays: 30 } } }); export const updateTrashSettings = async () => ({ ok: true, body: { settings: { retentionDays: 30 } } }); export const restoreTrashItem = async () => ({ ok: true, body: {} }); export const ackRestoreTrashItem = async () => ({ ok: true, body: {} }); export const purgeTrashItem = async () => ({ ok: true, body: {} }); export const emptyTrash = async () => ({ ok: true, body: {} }); export const trashPreviewUrl = (id) => "/omnimux/trash/" + id + "/preview"',
    './styles.js': 'export const injectAssetsStyles = () => {}',
    './use-assets-feed.js': 'export const useAssetsFeed = () => globalThis.__testStageFeed',
    './use-cloud-manifest.js': 'export const prefetchCloudManifest = () => {}; export const useCloudManifest = () => ({ manifest: null })',
    './ProductCategoryNav.jsx': 'export const ProductCategoryNav = () => null',
    './ProductTab.jsx': 'export const ProductTab = () => null',
    'omnimux-products/ui': 'export const ProductFormPage = () => null; export const ProductTopicsPage = () => null',
    './CreateProductMenu.jsx': 'export const CreateProductMenu = () => null',
    './GenerationsView.jsx': 'export const GenerationsCategoryNav = () => null; export const GenerationsView = () => null',
  })
}

function removalFeed(pendingRemove) {
  return {
    assets: [],
    visible: [],
    filterType: 'character',
    query: '',
    viewMode: 'grid',
    sortKey: 'updated',
    error: '',
    formError: '',
    busy: false,
    creating: null,
    detail: null,
    selectedIds: new Set(),
    selectedCount: 0,
    selecting: false,
    pendingRemove,
    clearSelection: () => {},
    setCreating: () => {},
    setError: () => {},
    setFilterType: () => {},
    setFormError: () => {},
    setQuery: () => {},
    setViewMode: () => {},
    setPendingRemove: () => {},
    handleCreate: () => {},
    handlePick: () => {},
    handleSaveDetail: () => {},
    handleConfirmDelete: () => {},
    handleOpenBatchDelete: () => {},
    refreshState: () => {},
  }
}

describe('UX overhaul regression: omnimux-assets', () => {
  it('keeps symmetric zh/en locales, unifies labels, drops fake import promise, and removes EN glitches', () => {
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
    assert.equal(zh['stage.title'], '资产库')
    assert.equal(en['stage.title'], 'Assets')
    assert.equal(zh['generations.source.all'], '全部')
    assert.equal(en['generations.source.all'], 'All')
    assert.equal(zh['generations.type.all'], '全部')
    assert.equal(en['generations.type.all'], 'All')
    assert.equal(GENERATION_SOURCES[0].defaultLabel, '全部')
    assert.equal(GENERATION_TYPES[0].defaultLabel, '全部')
    assert.equal(en['dim.opt.fantasy_genrex'], 'Fantasy')
    assert.match(en['product.empty'], /Add product/)
    assert.equal(zh['card.addToConversation'], '加入对话')
    assert.equal(zh['card.addedToConversation'], '已加入')
    assert.equal(zh['modal.addToConversation'], '加入对话')
    assert.equal(en['modal.addToConversation'], 'Add to chat')
    assert.equal('import.notice' in zh, false)
    assert.equal('import.button' in zh, false)
    assert.match(ASSETS_CSS, /\.omnimux-generations-skeleton-card\b/)
    assert.match(ASSETS_CSS, /\.omnimux-generations-error-box\b/)
    assert.match(ASSETS_CSS, /\.omnimux-generations-refresh-error\s*\{[\s\S]*?position:\s*fixed;/)
  })

  it('removes fake import button, clears selection off local tab, and fixes batch ConfirmModal copy', () => {
    const stageSrc = read('AssetsStage.jsx')
    assert.doesNotMatch(stageSrc, /import\.notice|import\.button|ImportIcon|confirm\.deleteSelected/)
    assert.doesNotMatch(stageSrc, /（关联资产:/)
    assert.match(stageSrc, /mapping\.removeHintBatch/)
    assert.match(stageSrc, /mapping\.removeHintSingle/)
    assert.match(stageSrc, /（关联资产：/)
    assert.match(stageSrc, /if \(sourceTab === 'cloud'\)\s*\{\s*return null\s*\}/)
    assert.match(stageSrc, /\{sourceTab === 'local' && feed\.filterType !== TRASH_FILTER_KEY \?\s*\(\s*<AssetsViewToggle/)
    assert.match(stageSrc, /\{sourceTab === 'local' && feed\.filterType !== TRASH_FILTER_KEY \? <AssetsSelectionBar/)
    assert.match(stageSrc, /feed\.clearSelection\?\.\(\)/)
    assert.match(stageSrc, /t\('select\.removeTitle'\)/)

    const productTabSrc = read('ProductTab.jsx')
    assert.doesNotMatch(productTabSrc, /（关联资产:/)
    assert.match(productTabSrc, /remove\.hintBatch/)
    assert.match(productTabSrc, /remove\.hintSingle/)
    assert.match(productTabSrc, /（关联资产：/)
    assert.match(productTabSrc, /variant="danger"/)
    assert.match(productTabSrc, /onAddToChat=\{\(product\) => deliverProductReference\(product\)\}/)

    const hubSrc = read('../asset-hub/AssetHubPanel.jsx')
    assert.doesNotMatch(hubSrc, /提示词已填入输入框/)
    assert.match(hubSrc, /isEn \? 'Upload service is unavailable' : '上传服务未就绪'/)
  })

  it('renders GenerationsView loading skeleton, retryable error recovery, and surfaces promote failures with aria-labels', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.HTMLElement = dom.window.HTMLElement

    let listMode = 'fail'
    let promoteCalls = []
    let resolvePendingList
    let pendingCreateReject = null
    let deferCreate = false
    const longPromptTitle = `${'a'.repeat(35)}/b/c😀 超长提示词测试生成一段包含很多形容词与场景细节的画面描述总共超过五十五个字符并且带有斜杠/分隔符`
    const apiStub = `
      export function listArtifacts() {
        return globalThis.__testAssetsApi.listArtifacts()
      }
      export function artifactPreviewUrl(id) { return '/preview/' + id }
      export function createAsset(payload) { return globalThis.__testAssetsApi.createAsset(payload) }
    `
    const { GenerationsView } = await loadBundledClientModule('GenerationsView.jsx', {
      './api.js': apiStub,
      './add-to-chat.js': 'export function addMediaToConversation() {}',
    })

    globalThis.__testAssetsApi = {
      listArtifacts: () => {
        if (listMode === 'pending') return new Promise((r) => { resolvePendingList = r })
        if (listMode === 'fail') return Promise.resolve({ ok: false, body: { error: 'backend-down' } })
        return Promise.resolve({
          ok: true,
          body: {
            artifacts: [{
              id: 'art_real_1',
              title: longPromptTitle,
              type: 'image',
              mime: 'image/png',
              created_at: new Date().toISOString(),
              source: { agent: 'image_generate', model: 'seedream' },
            }],
          },
        })
      },
      createAsset: (payload) => {
        promoteCalls.push(payload)
        if (deferCreate) {
          return new Promise((_resolve, reject) => {
            pendingCreateReject = reject
          })
        }
        return Promise.resolve({ ok: false, body: { message: '入库失败探针' } })
      },
    }

    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const t = (k) => zh[k] || k
    const origSetTimeout = globalThis.setTimeout
    const origClearTimeout = globalThis.clearTimeout
    const waitFor = async (predicate, message, timeoutMs = 1500) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (predicate()) return
        await new Promise((r) => origSetTimeout(r, 10))
      }
      assert.ok(predicate(), message)
    }

    // 1. Loading skeleton state
    listMode = 'pending'
    root.render(React.createElement(GenerationsView, { t, open: true }))
    await waitFor(
      () => container.querySelectorAll('.omnimux-generations-skeleton-card').length === 6,
      'expected 6 loading skeleton cards',
    )

    // 2. Settle into failure + Retry recovery
    listMode = 'fail'
    resolvePendingList({ ok: false, body: { error: 'backend-down' } })
    const findRetryBtn = () => Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes(zh['generations.retry']))
    await waitFor(() => Boolean(findRetryBtn()), 'failed load must offer Retry button')
    const retryBtn = findRetryBtn()

    listMode = 'ok'
    retryBtn.click()
    await waitFor(
      () => Boolean(container.querySelector(`button[aria-label="${zh['generations.promote']}"]`)),
      'promote button must appear with accessible aria-label after retry',
    )

    // 3. Card action buttons carry aria-label & Promote sends artifact_id + type='custom' and shows/dismisses toast cleanly
    const promoteBtn = container.querySelector(`button[aria-label="${zh['generations.promote']}"]`)
    assert.ok(promoteBtn, 'promote button must expose accessible aria-label')
    assert.ok(container.querySelector(`button[aria-label="${zh['generations.addToChat']}"]`))
    assert.ok(container.querySelector(`button[aria-label="${zh['generations.addToCanvas']}"]`))

    const captured4sTimers = []
    const captured2sTimers = []
    const active4sIds = new Set()
    const active2sIds = new Set()
    const cleared4sIds = new Set()
    const cleared2sIds = new Set()
    let nextTimerId = 900001
    let trackingPostUnmount = false
    let postUnmountTimeouts = 0
    globalThis.setTimeout = (fn, delay, ...rest) => {
      if (trackingPostUnmount) postUnmountTimeouts += 1
      if (delay === 4000) {
        const id = nextTimerId++
        active4sIds.add(id)
        captured4sTimers.push({ id, fn: () => fn(...rest) })
        return id
      }
      if (delay === 2000) {
        const id = nextTimerId++
        active2sIds.add(id)
        captured2sTimers.push({ id, fn: () => fn(...rest) })
        return id
      }
      return origSetTimeout(fn, delay, ...rest)
    }
    globalThis.clearTimeout = (id) => {
      if (active4sIds.delete(id)) {
        cleared4sIds.add(id)
        return
      }
      if (active2sIds.delete(id)) {
        cleared2sIds.add(id)
        return
      }
      return origClearTimeout(id)
    }
    const prevGlobalClipboard = globalThis.navigator?.clipboard
    const prevDomClipboard = dom.window.navigator?.clipboard
    const clipboardMock = { writeText: async () => {} }
    if (globalThis.navigator) globalThis.navigator.clipboard = clipboardMock
    if (dom.window.navigator) dom.window.navigator.clipboard = clipboardMock

    try {
      promoteBtn.click()
      await waitFor(
        () => Boolean(container.querySelector('.omnimux-generations-toast[role="alert"]')),
        'promote error must render in a floating overlay toast without shifting the grid',
      )
      assert.equal(promoteCalls.length, 1)
      assert.equal(promoteCalls[0].artifact_id, 'art_real_1')
      assert.equal(promoteCalls[0].type, 'custom')
      assert.equal(promoteCalls[0].name, `${'a'.repeat(35)} b c`)
      assert.equal(promoteCalls[0].name.isWellFormed(), true, 'promoted asset name must never split UTF-16 surrogate pairs')
      assert.equal(normalizeName(promoteCalls[0].name), promoteCalls[0].name)
      assert.equal(promoteCalls[0].name.includes('/'), false, 'promoted asset name must strip forbidden slash')
      assert.equal(promoteCalls[0].description, longPromptTitle, 'full prompt must be preserved in description')
      const toastAlert = container.querySelector('.omnimux-generations-toast[role="alert"]')
      assert.match(toastAlert.textContent || '', /入库失败探针/)
      assert.equal(container.querySelector('.omnimux-generations-container .omnimux-assets-error'), null)
      assert.match(ASSETS_CSS, /\.omnimux-generations-toast\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?background:\s*var\(--dsw-alias-bg-layer-2\);/)
      assert.equal(captured4sTimers.length, 1, 'promote error toast must schedule a 4000ms auto-dismiss timer')

      // Trigger the 4000ms timer and confirm auto-dismissal
      const dismissTimer = captured4sTimers.shift()
      active4sIds.delete(dismissTimer.id)
      dismissTimer.fn()
      await waitFor(
        () => container.querySelector('.omnimux-generations-toast') === null,
        '4000ms timer must auto-dismiss promote error toast',
      )

      // 4. Unmounting while BOTH promote-error (4000ms) and copy-badge (2000ms) timers are active must clearTimeout both
      promoteBtn.click()
      await waitFor(() => active4sIds.size === 1, 'expected active 4000ms promote error timer before unmount')
      const activeToastTimerId = Array.from(active4sIds)[0]

      const copyBtn = container.querySelector(`button[aria-label="${zh['generations.copyCite']}"]`)
      assert.ok(copyBtn, 'copy citation button must exist')
      copyBtn.click()
      await waitFor(() => active2sIds.size === 1, 'expected active 2000ms copy timer before unmount')
      const activeCopyTimerId = Array.from(active2sIds)[0]

      root.unmount()
      await waitFor(
        () => cleared4sIds.has(activeToastTimerId) && cleared2sIds.has(activeCopyTimerId),
        'unmounting GenerationsView must clearTimeout both active promote-error and copy timers',
      )
      assert.equal(active4sIds.size, 0)
      assert.equal(active2sIds.size, 0)

      // 5. Unmount before pending createAsset rejects -> must schedule ZERO timers at ANY delay
      const root2 = createRoot(container)
      captured4sTimers.length = 0
      root2.render(React.createElement(GenerationsView, { t, open: true }))
      await waitFor(
        () => Boolean(container.querySelector(`button[aria-label="${zh['generations.promote']}"]`)),
        'second GenerationsView mount must render promote button',
      )
      deferCreate = true
      container.querySelector(`button[aria-label="${zh['generations.promote']}"]`).click()
      await waitFor(() => typeof pendingCreateReject === 'function', 'expected pending createAsset promise')
      root2.unmount()
      await new Promise((r) => origSetTimeout(r, 20))
      trackingPostUnmount = true
      postUnmountTimeouts = 0
      pendingCreateReject(new Error('late unmount failure'))
      await new Promise((r) => origSetTimeout(r, 30))
      trackingPostUnmount = false
      assert.equal(postUnmountTimeouts, 0, 'rejection settling after unmount must not schedule ANY setTimeout at any delay')

      // 6. Hydrates promoted=true from listArtifacts across remount AND retains promoted state via lifted stage callback
      listMode = 'promoted-sync'
      let promotedListToggle = true
      globalThis.__testAssetsApi.listArtifacts = () => Promise.resolve({
        ok: true,
        body: {
          artifacts: [{
            id: 'art_promoted_1',
            title: '已入库作品',
            type: 'image',
            mime: 'image/png',
            promoted: promotedListToggle,
            created_at: new Date().toISOString(),
            source: { agent: 'image_generate', model: 'seedream' },
          }],
        },
      })
      function StageHarness() {
        const [tab, setTab] = React.useState('generations')
        const [promotedIds, setPromotedIds] = React.useState(() => new Set())
        return React.createElement(
          'div',
          null,
          React.createElement('button', { type: 'button', id: 'switch-tab', onClick: () => setTab((p) => (p === 'generations' ? 'local' : 'generations')) }, tab),
          tab === 'generations'
            ? React.createElement(GenerationsView, { t, open: true, promotedIds, onPromotedIdsChange: setPromotedIds })
            : React.createElement('div', { id: 'other-tab' }, 'other'),
        )
      }
      const root3 = createRoot(container)
      root3.render(React.createElement(StageHarness))
      await waitFor(
        () => Boolean(container.querySelector(`button[aria-label="${zh['generations.promoted']}"]`)),
        'remounted GenerationsView must hydrate promoted: true from artifacts API and disable duplicate promote button',
      )
      const persistedPromoteBtn = container.querySelector(`button[aria-label="${zh['generations.promoted']}"]`)
      assert.equal(persistedPromoteBtn.disabled, true)
      // Simulate server artifact list dropping the explicit promoted flag after optimistic lift, then switching tabs & back:
      container.querySelector('#switch-tab').click()
      await waitFor(() => Boolean(container.querySelector('#other-tab')), 'must unmount GenerationsView on tab switch')
      globalThis.__testAssetsApi.listArtifacts = () => Promise.resolve({
        ok: true,
        body: {
          artifacts: [{
            id: 'art_promoted_1',
            title: '已入库作品',
            type: 'image',
            mime: 'image/png',
            created_at: new Date().toISOString(),
            source: { agent: 'image_generate', model: 'seedream' },
          }],
        },
      })
      container.querySelector('#switch-tab').click()
      await waitFor(
        () => Boolean(container.querySelector(`button[aria-label="${zh['generations.promoted']}"]`)),
        'lifted promotedIds in StageHarness must persist across GenerationsView unmount/remount even without promoted field',
      )
      assert.equal(container.querySelector(`button[aria-label="${zh['generations.promoted']}"]`)?.disabled, true)
      root3.unmount()

      // 7. Switching tabs away while createAsset is pending preserves promoting state and applies completion across remount,
      //    and resists stale listArtifacts({ promoted: false }) settling after createAsset succeeds.
      const stageSrc = read('AssetsStage.jsx')
      assert.match(stageSrc, /promotingArtifactIds/)
      assert.match(stageSrc, /promoteVersionRef/)
      assert.match(stageSrc, /promotedAtVersionRef/)
      assert.match(stageSrc, /inFlightPromoteIdsRef/)

      let resolveSlowPromote = null
      let rejectUnmountPromote = null
      let resolveStaleList = null
      const promotedInServer = new Set()
      globalThis.__testAssetsApi.listArtifacts = () => {
        return Promise.resolve({
          ok: true,
          body: {
            artifacts: [
              {
                id: 'art_inflight_1',
                title: '切页保活作品',
                type: 'image',
                mime: 'image/png',
                promoted: promotedInServer.has('art_inflight_1'),
                created_at: new Date().toISOString(),
                source: { agent: 'image_generate', model: 'seedream' },
              },
              {
                id: 'art_inflight_2',
                title: '乱序列表竞态作品',
                type: 'image',
                mime: 'image/png',
                promoted: promotedInServer.has('art_inflight_2'),
                created_at: new Date().toISOString(),
                source: { agent: 'image_generate', model: 'seedream' },
              },
              {
                id: 'art_inflight_3',
                title: '切页失败清理作品',
                type: 'image',
                mime: 'image/png',
                promoted: false,
                created_at: new Date().toISOString(),
                source: { agent: 'image_generate', model: 'seedream' },
              },
            ],
          },
        })
      }
      globalThis.__testAssetsApi.createAsset = (payload) => {
        if (payload.artifact_id === 'art_inflight_3') {
          return new Promise((_resolve, reject) => {
            rejectUnmountPromote = reject
          })
        }
        return new Promise((resolve) => {
          resolveSlowPromote = resolve
        })
      }

      function FullLiftedStageHarness() {
        const [tab, setTab] = React.useState('generations')
        const [promotedIds, setPromotedIds] = React.useState(() => new Set())
        const [promotingIds, setPromotingIds] = React.useState(() => new Set())
        const promoteVersionRef = React.useRef(0)
        const promotedAtVersionRef = React.useRef(new Map())
        const inFlightPromoteIdsRef = React.useRef(new Set())
        return React.createElement(
          'div',
          null,
          React.createElement('button', { type: 'button', id: 'lifted-switch', onClick: () => setTab((p) => (p === 'generations' ? 'local' : 'generations')) }, tab),
          tab === 'generations'
            ? React.createElement(GenerationsView, {
                t,
                open: true,
                promotedIds,
                onPromotedIdsChange: setPromotedIds,
                promotingIds,
                onPromotingIdsChange: setPromotingIds,
                promoteVersionRef,
                promotedAtVersionRef,
                inFlightPromoteIdsRef,
              })
            : React.createElement('div', { id: 'lifted-other-tab' }, 'other'),
        )
      }

      const root4 = createRoot(container)
      root4.render(React.createElement(FullLiftedStageHarness))
      await waitFor(
        () => container.querySelectorAll('.omnimux-generation-card').length === 3,
        'FullLiftedStageHarness must render 3 artifacts',
      )

      // Start promoting art_inflight_1, switch away (unmount), switch back (remount while still pending)
      const cardsInitial = Array.from(container.querySelectorAll('.omnimux-generation-card'))
      const promoteBtn1 = cardsInitial[0].querySelector(`button[aria-label="${zh['generations.promote']}"]`)
      assert.ok(promoteBtn1)
      promoteBtn1.click()
      await waitFor(() => typeof resolveSlowPromote === 'function', 'expected pending createAsset for art_inflight_1')

      container.querySelector('#lifted-switch').click()
      await waitFor(() => Boolean(container.querySelector('#lifted-other-tab')), 'must switch away from Generations tab')
      container.querySelector('#lifted-switch').click()
      await waitFor(
        () => container.querySelectorAll('.omnimux-generation-card').length === 3,
        'remounted GenerationsView must render 3 artifacts',
      )
      const remountPromoteBtn1 = container.querySelectorAll('.omnimux-generation-card')[0].querySelector(`button[aria-label="${zh['generations.promote']}"]`)
      assert.equal(remountPromoteBtn1?.disabled, true, 'in-flight promoting state must remain disabled across unmount/remount')

      // Now resolve the first mount's createAsset while remounted view is showing promoted: false from listArtifacts
      resolveSlowPromote({ ok: true, body: { asset: { id: 'ast_inflight_1' } } })
      await waitFor(
        () => container.querySelectorAll('.omnimux-generation-card')[0].querySelector(`button[aria-label="${zh['generations.promoted']}"]`)?.disabled === true,
        'in-flight promotion completing after tab switch/remount must immediately update card to promoted',
      )

      // Test unmount-on-error: start promote on art_inflight_3, unmount, reject, remount -> promoting state cleared and 0 timers
      const promoteBtn3 = container.querySelectorAll('.omnimux-generation-card')[2].querySelector(`button[aria-label="${zh['generations.promote']}"]`)
      promoteBtn3.click()
      await waitFor(() => typeof rejectUnmountPromote === 'function', 'expected pending createAsset for art_inflight_3')
      container.querySelector('#lifted-switch').click()
      await waitFor(() => Boolean(container.querySelector('#lifted-other-tab')), 'must unmount before failure')
      trackingPostUnmount = true
      postUnmountTimeouts = 0
      rejectUnmountPromote(new Error('unmounted promote error'))
      await new Promise((r) => origSetTimeout(r, 30))
      trackingPostUnmount = false
      assert.equal(postUnmountTimeouts, 0, 'unmounted rejection with lifted promoting state must still schedule 0 error toast timers')
      container.querySelector('#lifted-switch').click()
      await waitFor(() => container.querySelectorAll('.omnimux-generation-card').length === 3, 'must remount after error')
      const remountPromoteBtn3 = container.querySelectorAll('.omnimux-generation-card')[2].querySelector(`button[aria-label="${zh['generations.promote']}"]`)
      assert.equal(remountPromoteBtn3?.disabled, false, 'failed in-flight promote must clear promoting lock across unmount')
      root4.unmount()

      // Test stale listArtifacts race: start slow listArtifacts -> promote art_inflight_2 -> resolve createAsset -> then resolve stale list

      function OpenToggleHarness() {
        const [openTab, setOpenTab] = React.useState(true)
        const [promotedIds, setPromotedIds] = React.useState(() => new Set(['art_inflight_1']))
        const [promotingIds, setPromotingIds] = React.useState(() => new Set())
        const promoteVersionRef = React.useRef(1)
        const promotedAtVersionRef = React.useRef(new Map([['art_inflight_1', 1]]))
        const inFlightPromoteIdsRef = React.useRef(new Set())
        return React.createElement(
          'div',
          null,
          React.createElement('button', { type: 'button', id: 'toggle-open', onClick: () => setOpenTab((v) => !v) }, String(openTab)),
          React.createElement(GenerationsView, {
            t,
            open: openTab,
            promotedIds,
            onPromotedIdsChange: setPromotedIds,
            promotingIds,
            onPromotingIdsChange: setPromotingIds,
            promoteVersionRef,
            promotedAtVersionRef,
            inFlightPromoteIdsRef,
          }),
        )
      }
      let slowListCall = 0
      globalThis.__testAssetsApi.listArtifacts = () => {
        slowListCall += 1
        if (slowListCall >= 2) {
          return new Promise((resolve) => {
            resolveStaleList = resolve
          })
        }
        return Promise.resolve({
          ok: true,
          body: {
            artifacts: [
              { id: 'art_inflight_1', title: 'A1', type: 'image', mime: 'image/png', promoted: true, created_at: new Date().toISOString(), source: { agent: 'image_generate' } },
              { id: 'art_inflight_2', title: 'A2', type: 'image', mime: 'image/png', promoted: false, created_at: new Date().toISOString(), source: { agent: 'image_generate' } },
            ],
          },
        })
      }
      resolveSlowPromote = null
      const root5 = createRoot(container)
      root5.render(React.createElement(OpenToggleHarness))
      await waitFor(() => container.querySelectorAll('.omnimux-generation-card').length === 2, 'OpenToggleHarness initial load must render 2 cards')
      // Toggle open off -> on to start a slow in-flight loadData() while cards remain mounted
      container.querySelector('#toggle-open').click()
      await new Promise((r) => origSetTimeout(r, 10))
      container.querySelector('#toggle-open').click()
      await waitFor(() => typeof resolveStaleList === 'function', 'expected in-flight listArtifacts from open toggle')

      // While stale listArtifacts is in-flight, promote art_inflight_2 to completion
      const promoteBtn2 = container.querySelectorAll('.omnimux-generation-card')[1].querySelector(`button[aria-label="${zh['generations.promote']}"]`)
      promoteBtn2.click()
      await waitFor(() => typeof resolveSlowPromote === 'function', 'expected pending createAsset for art_inflight_2')
      resolveSlowPromote({ ok: true, body: { asset: { id: 'ast_inflight_2' } } })
      await waitFor(
        () => container.querySelectorAll('.omnimux-generation-card')[1].querySelector(`button[aria-label="${zh['generations.promoted']}"]`)?.disabled === true,
        'art_inflight_2 must become promoted before stale list settles',
      )

      // Now settle the older stale listArtifacts with promoted: false for art_inflight_2 -> must NOT clear promoted state!
      resolveStaleList({
        ok: true,
        body: {
          artifacts: [
            { id: 'art_inflight_1', title: 'A1', type: 'image', mime: 'image/png', promoted: true, created_at: new Date().toISOString(), source: { agent: 'image_generate' } },
            { id: 'art_inflight_2', title: 'A2', type: 'image', mime: 'image/png', promoted: false, created_at: new Date().toISOString(), source: { agent: 'image_generate' } },
          ],
        },
      })
      await new Promise((r) => origSetTimeout(r, 25))
      assert.equal(
        container.querySelectorAll('.omnimux-generation-card')[1].querySelector(`button[aria-label="${zh['generations.promoted']}"]`)?.disabled,
        true,
        'stale listArtifacts settling after createAsset completion must not overwrite promoted state',
      )
      root5.unmount()
    } finally {
      globalThis.setTimeout = origSetTimeout
      globalThis.clearTimeout = origClearTimeout
      if (globalThis.navigator) globalThis.navigator.clipboard = prevGlobalClipboard
      if (dom.window.navigator) dom.window.navigator.clipboard = prevDomClipboard
    }
  })

  it('auto-fills AddAssetDialog name from file path, adds Cancel to AddAssetDialog and AssetDetail, and backs out of single-folder browse in 1 click', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.HTMLElement = dom.window.HTMLElement

    const { AddAssetDialog } = await loadBundledClientModule('AddAssetDialog.jsx', {})
    const { AssetDetail } = await loadBundledClientModule('AssetDetail.jsx', {})
    const { AssetBrowse } = await loadBundledClientModule('AssetBrowse.jsx', {
      './api.js': `
        export async function listAssetFiles() { return { ok: true, body: { entries: [] } } }
        export function previewUrl() { return '/p' }
        export function cloudMediaUrl(id) { return '/cloud/' + encodeURIComponent(id) }
        export async function revealAssetEntry() { return { ok: true } }
      `,
    })

    const t = (k) => zh[k] || k
    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)

    // 1. AddAssetDialog: Cancel button present & file name displays basename + fills asset name
    let addCancelled = false
    root.render(React.createElement(AddAssetDialog, {
      t,
      busy: false,
      onCancel: () => { addCancelled = true },
      onPick: async () => ['/fixtures/demo-pack/hero-portrait.png'],
      onSubmit: () => {},
    }))
    await new Promise((r) => setTimeout(r, 25))
    const pickBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === zh['add.pickFiles'])
    pickBtn.click()
    await new Promise((r) => setTimeout(r, 25))
    const inputs = container.querySelectorAll('input')
    assert.equal(inputs[0].value, 'hero-portrait')
    assert.equal(container.querySelector('.omnimux-assets-filelist-name')?.textContent, 'hero-portrait.png')
    const addCancelBtn = Array.from(container.querySelectorAll('.footer button')).find((b) => b.textContent === zh['add.cancel'])
    assert.ok(addCancelBtn)
    addCancelBtn.click()
    assert.equal(addCancelled, true)

    // 1b. Over-long filename (>40 chars) autofills AddAssetDialog within NAME_MAX=40 so Submit stays server-valid
    const longPickedPath = `/tmp/${'超长素材文件名自动填充测试'.repeat(6)}.png`
    root.render(React.createElement(AddAssetDialog, {
      key: 'overlong-autofill',
      t,
      busy: false,
      onCancel: () => {},
      onPick: async () => [longPickedPath],
      onSubmit: () => {},
    }))
    await new Promise((r) => setTimeout(r, 25))
    assert.equal(container.querySelector('.omnimux-assets-name-field')?.value, '')
    const longPickBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === zh['add.pickFiles'])
    longPickBtn.click()
    await new Promise((r) => setTimeout(r, 25))
    const longNameInput = container.querySelector('.omnimux-assets-name-field')
    assert.ok(longNameInput)
    assert.equal(longNameInput.value.startsWith('超长素材文件名自动填充测试'), true)
    assert.equal(longNameInput.value.length, 40)
    assert.equal(normalizeName(longNameInput.value), longNameInput.value)
    const longSubmitBtn = Array.from(container.querySelectorAll('.footer button')).find((b) => b.textContent === zh['add.submit'])
    assert.ok(longSubmitBtn && !longSubmitBtn.disabled)

    // 1c. Surrogate pair straddling NAME_MAX=40 is never split into an unpaired UTF-16 code unit
    const surrogatePath = `/tmp/${'a'.repeat(39)}😀.png`
    root.render(React.createElement(AddAssetDialog, {
      key: 'surrogate-boundary',
      t,
      busy: false,
      onCancel: () => {},
      onPick: async () => [surrogatePath],
      onSubmit: () => {},
    }))
    await new Promise((r) => setTimeout(r, 25))
    assert.equal(container.querySelector('.omnimux-assets-name-field')?.value, '')
    Array.from(container.querySelectorAll('button')).find((b) => b.textContent === zh['add.pickFiles']).click()
    await new Promise((r) => setTimeout(r, 25))
    const surrogateNameInput = container.querySelector('.omnimux-assets-name-field')
    assert.ok(surrogateNameInput)
    assert.equal(surrogateNameInput.value, 'a'.repeat(39))
    assert.equal(surrogateNameInput.value.isWellFormed(), true)
    assert.ok(surrogateNameInput.value.length <= 40)
    assert.equal(normalizeName(surrogateNameInput.value), surrogateNameInput.value)
    const promotedSurrogate = sanitizePromotedAssetName(`${'a'.repeat(39)}😀`, 'fallback')
    assert.equal(promotedSurrogate, 'a'.repeat(39))
    assert.equal(promotedSurrogate.isWellFormed(), true)
    assert.equal(normalizeName(promotedSurrogate), promotedSurrogate)

    // 2. AssetDetail: Cancel button present
    let detailClosed = false
    root.render(React.createElement(AssetDetail, {
      t,
      busy: false,
      asset: { id: 'a1', name: 'Demo', type: 'character', description: '' },
      onClose: () => { detailClosed = true },
      onSave: () => {},
    }))
    await new Promise((r) => setTimeout(r, 25))
    const detailCancelBtn = Array.from(container.querySelectorAll('.footer button')).find((b) => b.textContent === zh['detail.cancel'])
    assert.ok(detailCancelBtn)
    detailCancelBtn.click()
    assert.equal(detailClosed, true)

    // 3. AssetBrowse: single-folder asset exits in 1 click on Back
    let backedOut = 0
    root.render(React.createElement(AssetBrowse, {
      t,
      asset: {
        id: 'ast_1',
        name: 'Pack',
        files: [{ id: 'f1', original_name: 'sub', real_path: '/fixtures/sub', kind: 'directory' }],
      },
      onBack: () => { backedOut += 1 },
    }))
    await new Promise((r) => setTimeout(r, 30))
    const backBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === zh['browse.back'])
    assert.ok(backBtn)
    backBtn.click()
    assert.equal(backedOut, 1)

    root.unmount()
  })

  it('pressing Back at the root of a single-directory asset exits that asset in one click (#519 folder property)', async () => {
    const folders = fc.record({
      name: fc.constantFrom('sub', '配件', 'reference pack'),
      id: fc.nat(99).map((number) => `f${number}`),
      language: fc.constantFrom('zh', 'en'),
    })
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const { AssetBrowse } = await loadBundledClientModule('AssetBrowse.jsx', {
      './api.js': `
        export async function listAssetFiles() { return { ok: true, body: { entries: [] } } }
        export function previewUrl() { return '/p' }
        export function cloudMediaUrl(id) { return '/cloud/' + encodeURIComponent(id) }
        export async function revealAssetEntry() { return { ok: true } }
      `,
    })
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    const previousWindow = globalThis.window
    const previousDocument = globalThis.document
    const previousActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    let key = 0
    try {
      await fc.assert(fc.asyncProperty(folders, async ({ name, id, language }) => {
        let exits = 0
        const messages = new Map(Object.entries(language === 'zh' ? zh : en))
        const t = (label) => messages.get(label) || label
        await React.act(async () => {
          root.render(React.createElement(AssetBrowse, {
            key: ++key, t,
            asset: { id: 'ast_1', name: 'Pack', files: [{ id, original_name: name, real_path: `/fixtures/${name}`, kind: 'directory' }] },
            onBack: () => { exits += 1 },
          }))
        })
        const back = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === t('browse.back'))
        assert.ok(back)
        await React.act(async () => { back.click() })
        assert.equal(exits, 1)
      }), { seed: 519, numRuns: 10, examples: [[{ name: 'sub', id: 'f1', language: 'zh' }]] })
    } finally {
      await React.act(async () => { root.unmount() })
      dom.window.close()
      globalThis.window = previousWindow
      globalThis.document = previousDocument
      globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnv
    }
  })

  it('after reopening Generations, an older request cannot overwrite a newer successful grid (#519 generations property)', async () => {
    const outcomes = fc.record({
      order: fc.constantFrom('old-first', 'new-first'),
      staleSucceeds: fc.boolean(),
      title: fc.constantFrom('Newer Video Grid', '新一批生成素材', 'Reopened results'),
    })
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const { GenerationsView } = await loadBundledClientModule('GenerationsView.jsx', {
      './api.js': `
        export async function listArtifacts() { return globalThis.__uxGenPropertyList() }
        export function artifactPreviewUrl(id) { return '/preview?id=' + encodeURIComponent(id) }
        export async function createAsset() { throw new Error('unexpected request') }
      `,
      './add-to-chat.js': 'export function addMediaToConversation() {}',
    })
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    const previousWindow = globalThis.window
    const previousDocument = globalThis.document
    const previousActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const grid = (id, title) => ({ ok: true, body: { artifacts: [{ id, title, type: 'image', mime: 'image/png' }] } })
    let key = 0
    try {
      await fc.assert(fc.asyncProperty(outcomes, async ({ order, staleSucceeds, title }) => {
        const requests = []
        globalThis.__uxGenPropertyList = () => {
          const request = Promise.withResolvers()
          requests.push(request)
          return request.promise
        }
        key += 1
        const messages = new Map(Object.entries(en))
        const t = (label) => messages.get(label) || label
        for (const open of [true, false, true]) {
          await React.act(async () => { root.render(React.createElement(GenerationsView, { key, t, open })) })
        }
        assert.equal(requests.length, 2)
        const replies = [
          staleSucceeds ? grid('art_older', 'Stale Old Image') : { ok: false, body: { error: 'network-error' } },
          grid('art_newer', title),
        ]
        try {
          for (const slot of order === 'old-first' ? [0, 1] : [1, 0]) {
            await React.act(async () => { requests.at(slot).resolve(replies.at(slot)) })
            if (slot === 1 || order === 'new-first') assert.ok(container.textContent.includes(title))
          }
          assert.equal(container.textContent.includes('Stale Old Image'), false)
          assert.equal(Boolean(container.querySelector('.omnimux-generations-refresh-error')), false)
        } finally {
          for (const request of requests) request.resolve()
        }
      }), { seed: 520, numRuns: 12, examples: [[{ order: 'new-first', staleSucceeds: true, title: 'Newer Video Grid' }]] })
    } finally {
      delete globalThis.__uxGenPropertyList
      await React.act(async () => { root.unmount() })
      dom.window.close()
      globalThis.window = previousWindow
      globalThis.document = previousDocument
      globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnv
    }
  })

  it('drops stale out-of-order GenerationsView responses, preserves grid on refresh error or malformed payload, and keeps directory extension in AddAssetDialog', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document

    const makeArtifact = (id, title) => ({
      id,
      title,
      type: 'image',
      mime: 'image/png',
      created_at: new Date().toISOString(),
      source: { agent: 'image_generate', model: 'seedream' },
      promoted: false,
    })

    let listCall = 0
    let resolveReq1
    let resolveReq2
    globalThis.__uxGenRaceApi = {
      listArtifacts: () => {
        listCall += 1
        if (listCall === 1) return new Promise((r) => { resolveReq1 = r })
        if (listCall === 2) return new Promise((r) => { resolveReq2 = r })
        if (listCall === 3) return Promise.resolve({ ok: false, body: { error: 'network-error' } })
        if (listCall === 4) return Promise.resolve({ ok: true, body: { artifacts: [null] } })
        if (listCall === 5) return Promise.resolve({ ok: true, body: { artifacts: [{ title: 'missing-id' }] } })
        if (listCall === 6) return Promise.resolve({ ok: true, body: { artifacts: [{ id: 'art_invalid_title', type: 'video', title: { text: 'bad title' } }] } })
        if (listCall === 7) return Promise.resolve({ ok: true, body: { artifacts: [{ id: 'art_invalid_source', type: 'image', title: 'ok', source: { agent: { bad: true } } }] } })
        if (listCall === 8) return Promise.resolve({ ok: true, body: { artifacts: [{ id: 'art_\ud800_bad', type: 'image', title: 'surrogate' }] } })
        if (listCall === 9) return Promise.resolve({ ok: false, body: { error: 'filtered-network-error' } })
        return Promise.resolve({ ok: true, body: { artifacts: [makeArtifact('art_recovered', 'Recovered Item')] } })
      },
      createAsset: async () => ({ ok: true, body: { asset: { id: 'ast_1', name: 'New' } } }),
    }

    const genApiStub = `
      export async function listArtifacts(...args) { return globalThis.__uxGenRaceApi.listArtifacts(...args) }
      export function artifactPreviewUrl(id) { return '/omnimux/assets/artifacts/preview?id=' + encodeURIComponent(id) }
      export async function createAsset(payload) { return globalThis.__uxGenRaceApi.createAsset(payload) }
    `
    const { GenerationsView } = await loadBundledClientModule('GenerationsView.jsx', {
      './api.js': genApiStub,
      './add-to-chat.js': 'export function addMediaToConversation() {}',
    })
    const { AddAssetDialog } = await loadBundledClientModule('AddAssetDialog.jsx', {})

    const t = (k) => zh[k] || k
    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const flush = (ms = 25) => new Promise((r) => setTimeout(r, ms))

    try {
      // 1. Out-of-order listArtifacts(): slow req #1 must not overwrite newer req #2.
      await React.act(async () => {
        root.render(React.createElement(GenerationsView, { t, open: true }))
        await flush()
      })
      assert.equal(listCall, 1)
      await React.act(async () => {
        root.render(React.createElement(GenerationsView, { t, open: false }))
      })
      await React.act(async () => {
        root.render(React.createElement(GenerationsView, { t, open: true }))
        await flush()
      })
      assert.equal(listCall, 2)
      await React.act(async () => {
        resolveReq2({ ok: true, body: { artifacts: [makeArtifact('art_newer', 'Newer Video Grid')] } })
        await flush()
      })
      assert.ok((container.textContent || '').includes('Newer Video Grid'))
      await React.act(async () => {
        resolveReq1({ ok: true, body: { artifacts: [makeArtifact('art_stale', 'Stale Old Image')] } })
        await flush()
      })
      assert.ok((container.textContent || '').includes('Newer Video Grid'), 'newer result must stay visible')
      assert.equal((container.textContent || '').includes('Stale Old Image'), false, 'stale earlier reply must be ignored')

      // 2. Refresh error on existing grid preserves cached cards and shows .omnimux-generations-refresh-error.
      await React.act(async () => {
        root.render(React.createElement(GenerationsView, { t, open: false }))
      })
      await React.act(async () => {
        root.render(React.createElement(GenerationsView, { t, open: true }))
        await flush()
      })
      assert.equal(listCall, 3)
      assert.ok((container.textContent || '').includes('Newer Video Grid'), 'cached grid must remain visible on refresh failure')
      const errBanner1 = container.querySelector('.omnimux-generations-refresh-error')
      assert.ok(errBanner1, 'refresh failure over cached grid must render inline retry notice')

      // 3. Malformed array elements ([null], missing-id, object-valued title, object-valued source.agent)
      //    must not crash or clobber cached grid, and Retry banner stays visible even when active filter matches 0 cached rows.
      await React.act(async () => {
        errBanner1.querySelector('button')?.click()
        await flush()
      })
      assert.equal(listCall, 4)
      assert.ok((container.textContent || '').includes('Newer Video Grid'), '[null] payload must keep prior grid intact')
      const errBannerNull = container.querySelector('.omnimux-generations-refresh-error')
      assert.ok(errBannerNull, '[null] artifacts payload must render refresh error notice')

      await React.act(async () => {
        errBannerNull.querySelector('button')?.click()
        await flush()
      })
      assert.equal(listCall, 5)
      assert.ok((container.textContent || '').includes('Newer Video Grid'), 'missing-id element must keep prior grid intact')
      const errBannerMissingId = container.querySelector('.omnimux-generations-refresh-error')
      assert.ok(errBannerMissingId, 'missing-id element must render refresh error notice')

      await React.act(async () => {
        errBannerMissingId.querySelector('button')?.click()
        await flush()
      })
      assert.equal(listCall, 6)
      assert.ok((container.textContent || '').includes('Newer Video Grid'), 'object-valued title must keep prior grid intact without throwing')
      const errBannerBadTitle = container.querySelector('.omnimux-generations-refresh-error')
      assert.ok(errBannerBadTitle, 'object-valued title must render refresh error notice')

      await React.act(async () => {
        errBannerBadTitle.querySelector('button')?.click()
        await flush()
      })
      assert.equal(listCall, 7)
      assert.ok((container.textContent || '').includes('Newer Video Grid'), 'object-valued source.agent must keep prior grid intact')
      const errBannerBadSource = container.querySelector('.omnimux-generations-refresh-error')
      assert.ok(errBannerBadSource, 'object-valued source.agent must render refresh error notice')

      await React.act(async () => {
        errBannerBadSource.querySelector('button')?.click()
        await flush()
      })
      assert.equal(listCall, 8)
      assert.ok((container.textContent || '').includes('Newer Video Grid'), 'lone-surrogate artifact id must keep prior grid intact without URIError')
      const errBannerSurrogate = container.querySelector('.omnimux-generations-refresh-error')
      assert.ok(errBannerSurrogate, 'lone-surrogate artifact id must render refresh error notice')

      // Switch to active filter matching 0 cached items and trigger another refresh failure:
      // Retry banner MUST still render alongside EmptyState rather than being hidden by early return.
      await React.act(async () => {
        root.render(React.createElement(GenerationsView, { t, open: false, filterType: 'video' }))
      })
      await React.act(async () => {
        root.render(React.createElement(GenerationsView, { t, open: true, filterType: 'video' }))
        await flush()
      })
      assert.equal(listCall, 9)
      assert.ok(container.querySelector('.omnimux-assets-empty-wrap'), 'filtered-out cache shows search empty state')
      const errBannerFiltered = container.querySelector('.omnimux-generations-refresh-error')
      assert.ok(errBannerFiltered, 'Retry error banner must remain visible when cached artifacts exist but filters match 0 rows')
      await React.act(async () => {
        errBannerFiltered.querySelector('button')?.click()
        await flush()
      })
      assert.equal(listCall, 10)
      assert.equal(container.querySelector('.omnimux-generations-refresh-error'), null, 'Retry under empty filtered state must clear refresh error')
      await React.act(async () => {
        root.render(React.createElement(GenerationsView, { t, open: true, filterType: 'all' }))
        await flush()
      })
      assert.ok((container.textContent || '').includes('Recovered Item'))

      // 4. AddAssetDialog directory pick named Brand.v2 preserves extension, badge, and strips internal kind on submit.
      let submitted = null
      await React.act(async () => {
        root.render(React.createElement(AddAssetDialog, {
          t,
          busy: false,
          onCancel: () => {},
          onPick: async (kind) => (kind === 'directory' ? ['/fixtures/Brand.v2'] : ['/fixtures/single.png']),
          onSubmit: (payload) => { submitted = payload },
        }))
        await flush()
      })
      const dirPickBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === zh['add.pickFolders'])
      assert.ok(dirPickBtn)
      await React.act(async () => {
        dirPickBtn.click()
        await flush()
      })
      assert.equal(container.querySelector('.omnimux-assets-name-field')?.value, 'Brand.v2', 'directory pick must keep .v2 suffix intact')
      assert.equal(container.querySelector('.omnimux-assets-folder-badge'), null, 'directory row omits redundant folder pill next to FolderIcon')
      const submitBtn = Array.from(container.querySelectorAll('.footer button')).find((b) => b.textContent === zh['add.submit'])
      await React.act(async () => {
        submitBtn?.click()
        await flush()
      })
      assert.deepEqual(submitted?.files, [{ real_path: '/fixtures/Brand.v2' }], 'onSubmit must strip internal kind metadata')
    } finally {
      await React.act(async () => { root.unmount() })
      delete globalThis.__uxGenRaceApi
    }
  })

  it('preserves in-flight promote disabled state across real AssetsStage tab switches', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document

    let resolvePromote
    globalThis.__uxStageApi = {
      createAsset: () => new Promise((r) => { resolvePromote = r }),
      listArtifacts: async () => ({
        ok: true,
        body: {
          artifacts: [{
            id: 'art_stage_1',
            title: 'Stage Art One',
            type: 'image',
            mime: 'image/png',
            created_at: new Date().toISOString(),
            source: { agent: 'image_generate', model: 'seedream' },
            promoted: false,
          }],
        },
      }),
    }

    const noopComp = (name) => `export function ${name}() { return null }`
    const stageStubs = {
      './api.js': `
        export async function getState() { return { ok: true, body: { assets: [], lrev: 0, arev: 0 } } }
        export async function createAsset(payload) { return globalThis.__uxStageApi.createAsset(payload) }
        export async function updateAsset() { return { ok: true, body: { asset: {} } } }
        export async function deleteAsset() { return { ok: true } }
        export async function createAssetCategory() { return { ok: true, body: {} } }
        export async function renameAssetCategory() { return { ok: true, body: {} } }
        export async function deleteAssetCategory() { return { ok: true, body: {} } }
        export async function pickPath() { return { canceled: true, paths: [] } }
        export async function revealAssetEntry() { return { ok: true } }
        export async function listArtifacts(...args) { return globalThis.__uxStageApi.listArtifacts(...args) }
        export function artifactPreviewUrl(id) { return '/preview/' + id }
        export function previewUrl(id) { return '/preview/' + id }
        export function cloudMediaUrl(id) { return '/cloud/' + id }
        export async function cloudManifest() { return { ok: true, body: { items: [] } } }
        export async function listTrash() { return { ok: true, body: { items: [], countsByKind: {}, total: 0, settings: { retentionDays: 30 } } } }
        export async function getTrashSettings() { return { ok: true, body: { settings: { retentionDays: 30 } } } }
        export async function updateTrashSettings() { return { ok: true, body: { settings: { retentionDays: 30 } } } }
        export async function restoreTrashItem() { return { ok: true, body: {} } }
        export async function ackRestoreTrashItem() { return { ok: true, body: {} } }
        export async function purgeTrashItem() { return { ok: true, body: {} } }
        export async function emptyTrash() { return { ok: true, body: {} } }
        export function trashPreviewUrl(id) { return '/omnimux/trash/' + id + '/preview' }
      `,
      './add-to-chat.js': `
        export function addMediaToConversation() {}
        export function addAssetToConversation() {}
        export function inferAssetExtension() { return '' }
        export function pickCoverFile() { return null }
      `,
      './CloudAssetsView.jsx': noopComp('CloudAssetsView'),
      './ProductTab.jsx': noopComp('ProductTab'),
      './ProductCategoryNav.jsx': noopComp('ProductCategoryNav'),
      './CreateProductMenu.jsx': noopComp('CreateProductMenu'),
      './AssetPreviewModal.jsx': noopComp('AssetPreviewModal'),
      './text-editor/AssetTextEditorModal.jsx': noopComp('AssetTextEditorModal'),
      './AssetDetail.jsx': noopComp('AssetDetail'),
      './AssetBrowse.jsx': noopComp('AssetBrowse'),
      './AssetGrid.jsx': noopComp('AssetGrid'),
      './AddAssetDialog.jsx': "export const ASSET_TYPE_KEYS = ['character', 'scene', 'style', 'prop', 'knowledge', 'custom']; export function AddAssetDialog() { return null }",
      'omnimux-products/ui': [noopComp('ProductFormPage'), noopComp('ProductTopicsPage')].join('; '),
      './use-cloud-save.js': 'export function useCloudSave() { return {} }',
      './use-cloud-manifest.js': 'export function prefetchCloudManifest() {} export function useCloudManifest() { return { manifest: null } }',
    }

    const { AssetsStage } = await loadBundledClientModule('AssetsStage.jsx', stageStubs)
    const t = (k) => zh[k] || k
    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const flush = (ms = 30) => new Promise((r) => setTimeout(r, ms))

    try {
      await React.act(async () => {
        root.render(React.createElement(AssetsStage, { t, visible: true }))
        await flush()
      })
      const genTabBtn = container.querySelector('[data-tab-id="generations"]')
      assert.ok(genTabBtn, 'AssetsStage must render Generations tab')
      await React.act(async () => {
        genTabBtn.click()
        await flush()
      })

      const findPromoteBtn = () => container.querySelector(
        `.omnimux-generation-action-btn[aria-label="${zh['generations.promote']}"], .omnimux-generation-action-btn[aria-label="${zh['generations.promoted']}"]`,
      )
      const promoteBtn1 = findPromoteBtn()
      assert.ok(promoteBtn1 && !promoteBtn1.disabled, 'promote button starts enabled')
      await React.act(async () => {
        promoteBtn1.click()
        await flush()
      })
      assert.equal(typeof resolvePromote, 'function')
      assert.equal(findPromoteBtn()?.disabled, true, 'promote button must disable immediately while in flight')

      // Switch to local tab (unmounts GenerationsView) and back while promote is still in flight.
      await React.act(async () => {
        container.querySelector('[data-tab-id="local"]')?.click()
        await flush()
      })
      assert.equal(container.querySelector('.omnimux-generation-card'), null)
      await React.act(async () => {
        container.querySelector('[data-tab-id="generations"]')?.click()
        await flush()
      })
      assert.equal(findPromoteBtn()?.disabled, true, 'real AssetsStage must keep promote button disabled across tab switch while in flight')

      // Resolve promote and verify promoted state persists cleanly.
      await React.act(async () => {
        resolvePromote({ ok: true, body: { asset: { id: 'ast_stage_1', name: 'Stage Art One' } } })
        await flush()
      })
      assert.equal(findPromoteBtn()?.disabled, true, 'settled promote must keep button disabled as promoted')
    } finally {
      await React.act(async () => { root.unmount() })
      delete globalThis.__uxStageApi
    }
  })

  it('coalesces mid-flight Hub/window change events, ignores delayed promote after deletion, allows Enter on action buttons, and tolerates lone-surrogate titles', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.HTMLElement = dom.window.HTMLElement

    const hubHandlers = new Set()
    dom.window.__omnimuxHubEvents = {
      subscribe: (_topic, fn) => {
        hubHandlers.add(fn)
        return () => hubHandlers.delete(fn)
      },
    }

    let listCalls = 0
    const deferredLists = []
    let resolvePromote
    let deferPromote = false
    globalThis.__uxGenLiveApi = {
      listArtifacts: () => {
        listCalls += 1
        return new Promise((resolve) => { deferredLists.push(resolve) })
      },
      createAsset: () => {
        if (deferPromote) return new Promise((resolve) => { resolvePromote = resolve })
        return Promise.resolve({ ok: true, body: { asset: { id: 'ast_live' } } })
      },
    }

    const { GenerationsView } = await loadBundledClientModule('GenerationsView.jsx', {
      './api.js': `
        export async function listArtifacts() { return globalThis.__uxGenLiveApi.listArtifacts() }
        export function artifactPreviewUrl(id) { return '/preview/' + id }
        export async function createAsset() { return globalThis.__uxGenLiveApi.createAsset() }
      `,
      './add-to-chat.js': 'export function addMediaToConversation() {}',
    })

    const t = (k) => zh[k] || k
    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const flush = (ms = 25) => new Promise((r) => setTimeout(r, ms))
    const promoteBtn = () => container.querySelector(
      `.omnimux-generation-action-btn[aria-label="${zh['generations.promote']}"], .omnimux-generation-action-btn[aria-label="${zh['generations.promoted']}"]`,
    )
    const makeArtifacts = (promoted, extra = []) => ({
      ok: true,
      body: {
        artifacts: [
          {
            id: 'art_live_1',
            title: 'Live Sync Art',
            type: 'image',
            mime: 'image/png',
            created_at: new Date().toISOString(),
            source: { agent: 'image_generate', model: 'seedream' },
            promoted,
          },
          ...extra,
        ],
      },
    })

    let previewOpened = 0
    try {
      await React.act(async () => {
        root.render(React.createElement(GenerationsView, { t, open: true, onPreview: () => { previewOpened += 1 } }))
        await flush()
      })
      assert.equal(listCalls, 1)

      // 1. Multiple omnimux:assets:changed events firing WHILE GET #1 is still in flight coalesce into one queued GET #2.
      for (const fn of hubHandlers) fn({ type: 'omnimux:assets:changed' })
      dom.window.dispatchEvent(new dom.window.CustomEvent('omnimux:assets:changed'))
      assert.equal(listCalls, 1, 'mid-flight change events must queue rather than launching overlapping GETs')

      await React.act(async () => {
        deferredLists[0](makeArtifacts(false))
        await flush()
      })
      assert.equal(listCalls, 2, 'coalesced GET #2 must launch immediately once GET #1 finishes')

      await React.act(async () => {
        deferredLists[1](makeArtifacts(false))
        await flush()
      })
      assert.equal(listCalls, 2)
      assert.equal(promoteBtn()?.disabled, false)

      // 2. Enter key on focused action button must NOT bubble to parent card preview; Enter on card itself opens preview.
      const btn = promoteBtn()
      assert.ok(btn)
      const childEnter = new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      await React.act(async () => {
        btn.dispatchEvent(childEnter)
        await flush()
      })
      assert.equal(childEnter.defaultPrevented, false, 'Enter on child action button must not trigger card key handler')
      assert.equal(previewOpened, 0, 'Enter on child action button must never open card preview')

      const cardEl = container.querySelector('.omnimux-generation-card')
      const cardEnter = new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      await React.act(async () => {
        cardEl.dispatchEvent(cardEnter)
        await flush()
      })
      assert.equal(cardEnter.defaultPrevented, true)
      assert.equal(previewOpened, 1)

      // 3. Delayed createAsset settling AFTER an external deletion event + reload must NOT overwrite promoted: false.
      deferPromote = true
      await React.act(async () => {
        promoteBtn()?.click()
        await flush()
      })
      assert.equal(typeof resolvePromote, 'function')
      for (const fn of hubHandlers) fn({ type: 'omnimux:assets:changed' })
      assert.equal(listCalls, 3)
      await React.act(async () => {
        deferredLists[2](makeArtifacts(false, [{
          id: 'art_bad_title',
          title: 'Broken \uD800 Title',
          type: 'image',
          mime: 'image/png',
          created_at: new Date().toISOString(),
          source: { agent: 'image_generate', model: 'seedream' },
          promoted: false,
        }]))
        await flush()
      })
      await React.act(async () => {
        resolvePromote({ ok: true, body: { asset: { id: 'ast_stale_deleted' } } })
        await flush()
      })
      // If a follow-up reconciliation reload was scheduled, settle it with promoted: false as well.
      if (deferredLists[3]) {
        await React.act(async () => {
          deferredLists[3](makeArtifacts(false, [{
            id: 'art_bad_title',
            title: 'Broken \uD800 Title',
            type: 'image',
            mime: 'image/png',
            created_at: new Date().toISOString(),
            source: { agent: 'image_generate', model: 'seedream' },
            promoted: false,
          }]))
          await flush()
        })
      }
      assert.equal(promoteBtn()?.disabled, false, 'delayed createAsset after external deletion must not leave Promote stuck disabled')
      assert.ok((container.textContent || '').includes('Live Sync Art'), 'one lone-surrogate title must not hide valid artifacts')
      assert.ok((container.textContent || '').includes('Broken \uFFFD Title'), 'lone-surrogate title must render safely with replacement char')

      await React.act(async () => { root.unmount() })
      assert.equal(hubHandlers.size, 0, 'unmounting GenerationsView must unsubscribe hub listener')
      await React.act(async () => {
        dom.window.dispatchEvent(new dom.window.CustomEvent('omnimux:assets:changed'))
        await flush()
      })
      assert.equal(listCalls <= 4, true)
    } finally {
      delete globalThis.__uxGenLiveApi
    }
  })

  it('uploads in AssetHubPanel via native/web picker and JSON POST /omnimux/assets/library rather than FormData', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.HTMLElement = dom.window.HTMLElement

    const fetchCalls = []
    const stubFetch = async (url, init = {}) => {
      fetchCalls.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body })
      if (url === '/omnimux/assets/pick') {
        return { ok: true, status: 200, json: async () => ({ path: '/fixtures/Hero Shot.png', paths: ['/fixtures/Hero Shot.png'] }) }
      }
      if (url === '/omnimux/assets/library' && init.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ asset: { id: 'ast_hub_1', name: 'Hero Shot' }, lrev: 2 }) }
      }
      return { ok: true, status: 200, json: async () => ({ assets: [] }) }
    }

    const { AssetHubPanel } = await loadBundledClientModule('../asset-hub/AssetHubPanel.jsx', {
      './AssetHubHeader.jsx': 'export function AssetHubHeader() { return null }',
      './AssetHubGrid.jsx': 'export function AssetHubGrid() { return null }',
      './AssetHubToolbar.jsx': `
        const React = require('react')
        export function AssetHubToolbar({ onActionClick }) {
          return React.createElement('button', { type: 'button', className: 'omx-hub-toolbar__action', onClick: onActionClick }, 'Upload')
        }
      `,
      './styles/asset-hub-styles.js': 'export function installAssetHubStyles() {}',
      '@omnimux/client-shared/asset-hub-store': `
        const SNAP = { activeTab: 'assets', secondaryFilters: { assets: '全部' }, searchQuery: '' }
        const STORE = {
          subscribe: () => () => {},
          getSnapshot: () => SNAP,
          setIsFullscreen: () => {},
          setActiveTab: () => {},
          setSecondaryFilter: () => {},
          setSearchQuery: () => {},
        }
        export function getGlobalAssetHubNavStore() { return STORE }
      `,
      '@omnimux/client-shared/asset-hub-data': `
        export async function loadAssetHubData() { return [] }
        export function filterAssetHubItems(items) { return items || [] }
        export function adaptCardToAttachmentPayload(x) { return x }
        export function getAssetHubCardPrompt() { return '' }
      `,
      '@omnimux/client-shared/attachments-store': `
        const EMPTY = []
        const ATT_STORE = {
          subscribe: () => () => {},
          getSnapshot: () => EMPTY,
          getActiveSessionId: () => 'sess_test',
          getAttachments: () => EMPTY,
          addAttachment: () => ({ ok: true }),
          removeAttachment: () => {},
        }
        export function getGlobalAttachmentStore() { return ATT_STORE }
      `,
      '@omnimux/client-shared/library-prompt': `
        export const LIBRARY_STAGE_PROMPT_EVENT = 'omx-prompt'
        export const COMPOSER_DRAFT_CHANGED_EVENT = 'omx-draft-changed'
        export function promptForCard() { return '' }
        export function mergeLibraryPrompt(draft, prompt) { return draft ? draft + '\\n' + prompt : prompt }
        export function removeLibraryPrompt(draft) { return String(draft || '') }
        export function draftContainsLibraryPrompt() { return false }
        export function resolveAttachmentAutoPrompt() { return '' }
      `,
      '@omnimux/client-shared/skill-event': `
        export function publishActiveSkill() { return null }
        export function readActiveSkill() { return null }
        export function requestSkillAttach() {}
        export function subscribeSkillChanged() { return () => {} }
      `,
      '@omnimux/client-shared/picker-cards/asset-card': 'export function ensureAssetCardStyles() {}',
      '@omnimux/client-shared/picker-cards/product-card': 'export function ensureProductCardStyles() {}',
      '@omnimux/client-shared/picker-cards/inspiration-card': 'export function ensureInspirationCardStyles() {}',
      '@omnimux/client-shared/library-flow': 'export function ensureLibraryFlowStyles() {}',
    })

    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const flush = (ms = 25) => new Promise((r) => setTimeout(r, ms))
    try {
      // 1. Web picker flow: POST /omnimux/assets/pick -> JSON POST /omnimux/assets/library
      await React.act(async () => {
        root.render(React.createElement(AssetHubPanel, { fetchImpl: stubFetch, desktop: {} }))
        await flush()
      })
      await React.act(async () => {
        container.querySelector('.omx-hub-toolbar__action')?.click()
        await flush()
      })
      const pickReq = fetchCalls.find((c) => c.url === '/omnimux/assets/pick')
      const createReq = fetchCalls.find((c) => c.url === '/omnimux/assets/library' && c.method === 'POST')
      assert.ok(pickReq, 'web AssetHub upload must call POST /omnimux/assets/pick')
      assert.ok(createReq, 'AssetHub upload must call JSON POST /omnimux/assets/library')
      assert.equal(typeof createReq.body, 'string', 'create payload must be serialized JSON, never FormData')
      assert.equal(createReq.headers['Content-Type'], 'application/json')
      assert.deepEqual(JSON.parse(createReq.body), {
        name: 'Hero Shot',
        type: 'custom',
        files: [{ real_path: '/fixtures/Hero Shot.png' }],
      })

      // 2. Desktop IPC picker flow: uses dshDesktop.filePicker.open without hitting /omnimux/assets/pick, then JSON POST
      fetchCalls.length = 0
      const ipcCalls = []
      const desktopBridge = {
        protocolVersion: 1,
        filePicker: {
          version: 1,
          open: async (opts) => {
            ipcCalls.push(opts)
            return { ok: true, path: '/fixtures/Desktop Dir/Scene One.png', paths: ['/fixtures/Desktop Dir/Scene One.png'] }
          },
        },
      }
      await React.act(async () => {
        root.render(React.createElement(AssetHubPanel, { fetchImpl: stubFetch, desktop: desktopBridge }))
        await flush()
      })
      await React.act(async () => {
        container.querySelector('.omx-hub-toolbar__action')?.click()
        await flush()
      })
      assert.equal(ipcCalls.length, 1)
      assert.equal(fetchCalls.some((c) => c.url === '/omnimux/assets/pick'), false)
      const ipcCreateReq = fetchCalls.find((c) => c.url === '/omnimux/assets/library' && c.method === 'POST')
      assert.ok(ipcCreateReq)
      assert.deepEqual(JSON.parse(ipcCreateReq.body), {
        name: 'Scene One',
        type: 'custom',
        files: [{ real_path: '/fixtures/Desktop Dir/Scene One.png' }],
      })
    } finally {
      await React.act(async () => { root.unmount() })
    }
  })

  it('asset removal dialogs localize the exact selection and dispatch only the chosen action (#519 removal property)', async () => {
    const selections = fc.record({
      count: fc.integer({ min: 1, max: 12 }),
      language: fc.constantFrom('zh', 'en'),
      name: fc.constantFrom('角色 $& 01', 'Summer Pack', '参考素材'),
      action: fc.constantFrom('confirm', 'cancel'),
    })
    const { AssetsStage } = await loadRemovalStage()
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    const priorWindow = globalThis.window
    const priorDocument = globalThis.document
    const priorActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT
    const priorFeed = globalThis.__testStageFeed
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    let key = 0
    try {
      await fc.assert(fc.asyncProperty(selections, async ({ count, language, name, action }) => {
        const ids = Array.from({ length: count }, (_, index) => `asset-${index + 1}`)
        const names = ids.map((id) => `${name} ${id}`)
        const [firstName] = names
        const calls = []
        const pendingRemove = { ids, names, isBatch: count > 1 }
        globalThis.__testStageFeed = {
          ...removalFeed(pendingRemove),
          handleConfirmDelete: () => { calls.push('confirm') },
          setPendingRemove: (next) => {
            assert.equal(next, null)
            calls.push('cancel')
          },
        }
        const english = language === 'en'
        const messages = new Map(Object.entries(english ? en : zh))
        const t = (label) => messages.get(label) ?? label
        await React.act(async () => {
          root.render(React.createElement(AssetsStage, { key: ++key, t, productT: t, visible: false }))
        })
        const title = container.querySelector('[data-confirm-title]')?.textContent
        const detail = container.querySelector('[data-confirm-message]')?.textContent
        if (count === 1) {
          assert.equal(title, english ? `Remove "${firstName}" from library?` : `确认从资产库移除「${firstName}」？`)
          assert.ok(detail?.includes(firstName), 'the single-item message must preserve the literal name')
        } else {
          assert.equal(title, english ? `Remove these ${count} items from library?` : `确认从资产库移除这 ${count} 项？`)
          assert.ok(detail?.includes(english ? `${count} asset library copies` : `这 ${count} 项`))
          assert.equal(detail.includes(firstName), false)
        }
        const confirm = container.querySelector('[data-confirm-ok]')
        const cancel = container.querySelector('[data-confirm-cancel]')
        assert.equal(confirm?.textContent, english ? 'Remove' : '确认移除')
        assert.equal(cancel?.textContent, english ? 'Cancel' : '取消')
        await React.act(async () => { (action === 'confirm' ? confirm : cancel).click() })
        assert.deepEqual(calls, [action])
      }), { seed: 519, numRuns: 14, examples: [
        [{ count: 2, language: 'zh', name: '角色 $& 01', action: 'confirm' }],
        [{ count: 2, language: 'en', name: '角色 $& 01', action: 'cancel' }],
        [{ count: 1, language: 'en', name: '角色 $& 01', action: 'confirm' }],
      ] })
    } finally {
      await React.act(async () => { root.unmount() })
      dom.window.close()
      globalThis.window = priorWindow
      globalThis.document = priorDocument
      globalThis.IS_REACT_ACT_ENVIRONMENT = priorActEnvironment
      globalThis.__testStageFeed = priorFeed
    }
  })

  it('renders single-vs-batch removal ConfirmModal copy with linked asset name and verbatim $& characters in ProductTab and AssetsStage', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      HTMLElement: globalThis.HTMLElement,
      __testProductsUi: globalThis.__testProductsUi,
      __testStageFeed: globalThis.__testStageFeed,
    }
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.HTMLElement = dom.window.HTMLElement

    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const flush = (ms = 25) => new Promise((r) => setTimeout(r, ms))
    const assetsT = (k) => zh[k] ?? k

    try {
      const { zh: productsZh } = await loadBundledClientModule({
        stdin: "export { zh } from 'omnimux-products/ui'",
      })
      assert.equal(typeof productsZh['remove.hintSingle'], 'string')
      const productT = (k) => Object.getOwnPropertyDescriptor(productsZh, k)?.value ?? k
      globalThis.__testProductsUi = {
        getState: async () => ({
          ok: true,
          body: {
            products: [
              { id: 'p1', name: 'A$&B 套装', kind: 'physical' },
              { id: 'p2', name: '第二款产品', kind: 'physical' },
            ],
          },
        }),
      }
      const { ProductTab } = await loadBundledClientModule('ProductTab.jsx', {
        'omnimux-products/ui': `
          const React = require('react')
          export const ChatIcon = () => null
          export const CreateProductMenu = () => null
          export const ProductGrid = ({ products = [], onToggleSelect }) =>
            React.createElement('div', null, products.map((p) =>
              React.createElement('button', {
                key: p.id,
                type: 'button',
                'data-toggle-id': p.id,
                onClick: () => onToggleSelect?.(p),
              }, p.name)))
          export function getState() { return globalThis.__testProductsUi.getState() }
          export function createProduct() { return Promise.resolve({ ok: true }) }
          export function updateProduct() { return Promise.resolve({ ok: true }) }
          export function deleteProduct() { return Promise.resolve({ ok: true }) }
          export function retryImportJob() { return Promise.resolve({ ok: true }) }
          export function getProductForEdit() { return Promise.resolve({ ok: true, body: {} }) }
          export function deliverProductReference() {}
          export function injectProductsStyles() {}
          export function pickPath() { return Promise.resolve(null) }
        `,
        './use-form-file-picker.js': 'export function useFormFilePicker() { return () => Promise.resolve(null) }',
      })

      await React.act(async () => {
        root.render(React.createElement(ProductTab, { t: productT, visible: true }))
        await flush()
      })
      await React.act(async () => {
        container.querySelector('[data-toggle-id="p1"]')?.click()
        await flush()
      })
      await React.act(async () => {
        container.querySelector('button[data-variant="danger"]')?.click()
        await flush()
      })
      assert.equal(container.querySelector('[data-confirm-title]')?.textContent, '确认从产品库移除「A$&B 套装」？')
      assert.match(container.querySelector('[data-confirm-message]')?.textContent || '', /关联资产：A\$&B 套装/)
      assert.doesNotMatch(container.querySelector('[data-confirm-message]')?.textContent || '', /这 1 项/)

      await React.act(async () => {
        container.querySelector('[data-confirm-cancel]')?.click()
        await flush()
      })
      await React.act(async () => {
        container.querySelector('[data-toggle-id="p2"]')?.click()
        await flush()
      })
      await React.act(async () => {
        container.querySelector('button[data-variant="danger"]')?.click()
        await flush()
      })
      assert.equal(container.querySelector('[data-confirm-title]')?.textContent, '确认从产品库移除这 2 项？')
      assert.match(container.querySelector('[data-confirm-message]')?.textContent || '', /这 2 项/)
      assert.doesNotMatch(container.querySelector('[data-confirm-message]')?.textContent || '', /A\$&B 套装|关联资产/)

      await React.act(async () => {
        container.querySelector('[data-confirm-cancel]')?.click()
        await flush()
      })
      await React.act(async () => {
        container.querySelector('[data-toggle-id="p2"]')?.click()
        await flush()
      })
      const productFallbackT = (k) => (k === 'remove.hintSingle' ? k : (Object.getOwnPropertyDescriptor(productsZh, k)?.value ?? k))
      await React.act(async () => {
        root.render(React.createElement(ProductTab, { t: productFallbackT, visible: true }))
        await flush()
      })
      await React.act(async () => {
        container.querySelector('button[data-variant="danger"]')?.click()
        await flush()
      })
      assert.equal(
        container.querySelector('[data-confirm-message]')?.textContent,
        '仅从产品库移除引用，本地磁盘源文件不受影响。（关联资产：A$&B 套装）',
      )

      const { AssetsStage } = await loadRemovalStage()

      // Even if a stale isBatch: true flag is passed with 1 id, ConfirmRemoveDialogItem must use the single-item copy.
      globalThis.__testStageFeed = removalFeed({ ids: ['a1'], names: ['角色 $& 01'], isBatch: true })
      await React.act(async () => {
        root.render(React.createElement(AssetsStage, { key: 'stage-single', t: assetsT, productT, visible: false }))
        await flush()
      })
      assert.equal(container.querySelector('[data-confirm-title]')?.textContent, '确认从资产库移除「角色 $& 01」？')
      assert.match(container.querySelector('[data-confirm-message]')?.textContent || '', /关联资产：角色 \$& 01/)
      assert.doesNotMatch(container.querySelector('[data-confirm-message]')?.textContent || '', /这 1 项/)

      globalThis.__testStageFeed = removalFeed({ ids: ['a1', 'a2'], names: ['角色 $& 01', '角色 02'] })
      await React.act(async () => {
        root.render(React.createElement(AssetsStage, { key: 'stage-batch', t: assetsT, productT, visible: false }))
        await flush()
      })
      assert.equal(container.querySelector('[data-confirm-title]')?.textContent, '确认从资产库移除这 2 项？')
      assert.match(container.querySelector('[data-confirm-message]')?.textContent || '', /这 2 项/)
      assert.doesNotMatch(container.querySelector('[data-confirm-message]')?.textContent || '', /角色 \$& 01|关联资产/)

      const assetsFallbackT = (k) => (k === 'mapping.removeHintSingle' ? k : (zh[k] ?? k))
      globalThis.__testStageFeed = removalFeed({ ids: ['a1'], names: ['角色 $& 01'] })
      await React.act(async () => {
        root.render(React.createElement(AssetsStage, { key: 'stage-fallback', t: assetsFallbackT, productT, visible: false }))
        await flush()
      })
      assert.equal(
        container.querySelector('[data-confirm-message]')?.textContent,
        '会回收资产库副本，不删除本机原始文件。（关联资产：角色 $& 01）',
      )
    } finally {
      await React.act(async () => { root.unmount() })
      dom.window.close()
      for (const [k, v] of Object.entries(prevGlobals)) {
        if (v === undefined) delete globalThis[k]
        else globalThis[k] = v
      }
    }
  })
})
